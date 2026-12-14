/**
 * UNIFIED PHYSICAL & DIGITAL TRANSITION SYSTEM IDENTIFICATION (Section 11)
 * (`core/packages/domain/world/digital-sysid.js`)
 *
 * Pure ES module — compatible with Node >=22 and browsers, zero external npm dependencies.
 *
 * Implements a shared partially-observed transition-system identification abstraction (S, A, T, O)
 * that keeps continuous physical dynamical state representations (SI units, continuous vectors,
 * ensemble parameter posteriors) and discrete digital GUI/app/CLI transition graphs strictly
 * distinct while reusing common uncertainty quantification, active querying, L*-style
 * counterexample discovery, executable behavioral contract synthesis, and leakage-proof
 * independent held-out validation.
 *
 * Exports:
 *   - TRANSITION_DOMAINS
 *   - sha256Hex, canonicalJson, fingerprintTransition, fingerprintTrace
 *   - assertTransitionSystemInterface
 *   - DigitalAppTransitionModel
 *   - PhysicalTransitionAdapter
 *   - CoupledPhysicalDigitalBridge
 *   - TransitionSystemIdentifier
 *   - verifyBehavioralContract
 */

// ============================================================================
// Constants & Helpers
// ============================================================================

export const TRANSITION_DOMAINS = Object.freeze({
    DIGITAL: 'digital',
    PHYSICAL: 'physical',
    COUPLED: 'coupled',
});

export const DIGITAL_ACTION_TYPES = Object.freeze([
    'click',
    'type',
    'hotkey',
    'submit',
    'api_call',
]);

const LOG2 = Math.log(2);
const log2 = x => (x > 0 ? Math.log(x) / LOG2 : 0);
const clamp = (x, lo, hi) => (Number.isFinite(x) ? Math.max(lo, Math.min(hi, x)) : lo);
const round6 = x => (Number.isFinite(x) ? Math.round(x * 1e6) / 1e6 : 0);

function deepClone(v) {
    if (v === null || typeof v !== 'object') return v;
    if (ArrayBuffer.isView(v)) return Array.from(v);
    if (Array.isArray(v)) return v.map(deepClone);
    if (v instanceof Map) return new Map([...v.entries()].map(([k, val]) => [deepClone(k), deepClone(val)]));
    if (v instanceof Set) return new Set([...v.values()].map(deepClone));
    const out = {};
    for (const [k, val] of Object.entries(v)) out[k] = deepClone(val);
    return out;
}

/**
 * Deterministic key-sorted canonical JSON serialization for reproducible hashing & keying.
 */
export function canonicalJson(value) {
    if (value === null) return 'null';
    if (value === undefined) return 'null';
    const t = typeof value;
    if (t === 'boolean') return value ? 'true' : 'false';
    if (t === 'number') {
        if (!Number.isFinite(value)) return 'null';
        return Object.is(value, -0) ? '0' : JSON.stringify(value);
    }
    if (t === 'string') return JSON.stringify(value);
    if (ArrayBuffer.isView(value)) {
        return `[${Array.from(value, x => canonicalJson(x)).join(',')}]`;
    }
    if (Array.isArray(value)) {
        return `[${value.map(v => canonicalJson(v)).join(',')}]`;
    }
    if (value instanceof Set) {
        const items = [...value].map(v => canonicalJson(v)).sort();
        return `[${items.join(',')}]`;
    }
    if (value instanceof Map) {
        const entries = [...value.entries()]
            .map(([k, v]) => [String(k), v])
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
    }
    if (t === 'object') {
        const keys = Object.keys(value)
            .filter(k => value[k] !== undefined && typeof value[k] !== 'function')
            .sort();
        return `{${keys.map(k => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
    }
    return 'null';
}

// ============================================================================
// Pure-JS FIPS 180-4 SHA-256 (synchronous, Node >=22 & browser compatible)
// ============================================================================

const SHA256_K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const TEXT_ENCODER = new TextEncoder();

/**
 * Pure-JS FIPS 180-4 SHA-256 returning a 64-char lowercase hex string.
 */
export function sha256Hex(input) {
    const bytes = input instanceof Uint8Array
        ? input
        : TEXT_ENCODER.encode(typeof input === 'string' ? input : canonicalJson(input));

    const bitLenHi = Math.floor((bytes.length * 8) / 0x100000000);
    const bitLenLo = (bytes.length * 8) >>> 0;
    const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
    const padded = new Uint8Array(paddedLen);
    padded.set(bytes);
    padded[bytes.length] = 0x80;
    const view = new DataView(padded.buffer);
    view.setUint32(paddedLen - 8, bitLenHi, false);
    view.setUint32(paddedLen - 4, bitLenLo, false);

    let h0 = 0x6a09e667;
    let h1 = 0xbb67ae85;
    let h2 = 0x3c6ef372;
    let h3 = 0xa54ff53a;
    let h4 = 0x510e527f;
    let h5 = 0x9b05688c;
    let h6 = 0x1f83d9ab;
    let h7 = 0x5be0cd19;

    const w = new Uint32Array(64);
    for (let offset = 0; offset < paddedLen; offset += 64) {
        for (let i = 0; i < 16; i++) {
            w[i] = view.getUint32(offset + i * 4, false);
        }
        for (let i = 16; i < 64; i++) {
            const w15 = w[i - 15];
            const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
            const w2 = w[i - 2];
            const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
            w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
        }

        let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
        for (let i = 0; i < 64; i++) {
            const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
            const ch = (e & f) ^ (~e & g);
            const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
            const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
            const maj = (a & b) ^ (a & c) ^ (b & c);
            const temp2 = (S0 + maj) >>> 0;

            h = g;
            g = f;
            f = e;
            e = (d + temp1) >>> 0;
            d = c;
            c = b;
            b = a;
            a = (temp1 + temp2) >>> 0;
        }

        h0 = (h0 + a) >>> 0;
        h1 = (h1 + b) >>> 0;
        h2 = (h2 + c) >>> 0;
        h3 = (h3 + d) >>> 0;
        h4 = (h4 + e) >>> 0;
        h5 = (h5 + f) >>> 0;
        h6 = (h6 + g) >>> 0;
        h7 = (h7 + h) >>> 0;
    }

    return [h0, h1, h2, h3, h4, h5, h6, h7]
        .map(x => x.toString(16).padStart(8, '0'))
        .join('');
}

/**
 * Compute a canonical SHA-256 fingerprint for a single transition record
 * (fromState, action, toState, observables).
 */
export function fingerprintTransition(transition) {
    const payload = {
        fromState: transition?.fromState ?? null,
        action: transition?.action ?? null,
        toState: transition?.toState ?? null,
        ...(transition?.observables !== undefined ? { observables: transition.observables } : {}),
    };
    return sha256Hex(`transition:v1:${canonicalJson(payload)}`);
}

/**
 * Compute a canonical SHA-256 fingerprint for an entire trace (sequence of transitions).
 */
export function fingerprintTrace(trace) {
    const transitions = Array.isArray(trace) ? trace : (trace?.transitions ?? []);
    const normalized = transitions.map(t => ({
        fromState: t?.fromState ?? null,
        action: t?.action ?? null,
        toState: t?.toState ?? null,
        ...(t?.observables !== undefined ? { observables: t.observables } : {}),
    }));
    return sha256Hex(`trace:v1:${canonicalJson(normalized)}`);
}

// ============================================================================
// TransitionSystemInterface Validator
// ============================================================================

const REQUIRED_INTERFACE_METHODS = [
    'stateKey',
    'actionKey',
    'predict',
    'epistemicUncertainty',
    'observeTransition',
];

export function assertTransitionSystemInterface(system) {
    if (!system || typeof system !== 'object') {
        throw new TypeError('Transition system must be a non-null object');
    }
    if (!Object.values(TRANSITION_DOMAINS).includes(system.domain)) {
        throw new TypeError(`Transition system must declare domain in ${Object.values(TRANSITION_DOMAINS).join('|')}`);
    }
    for (const m of REQUIRED_INTERFACE_METHODS) {
        if (typeof system[m] !== 'function') {
            throw new TypeError(`Transition system missing required interface method "${m}()"`);
        }
    }
    return system;
}

// ============================================================================
// DigitalAppTransitionModel (Discrete Attributed GUI / App / CLI State Graph)
// ============================================================================

function assertDigitalState(state) {
    if (state === null || state === undefined) {
        throw new TypeError('DigitalAppTransitionModel requires a non-null discrete digital state');
    }
    if (Array.isArray(state) || ArrayBuffer.isView(state)) {
        throw new TypeError('DigitalAppTransitionModel rejects raw numeric state vectors; use PhysicalTransitionAdapter for continuous SI physical state');
    }
    if (typeof state === 'object') {
        if (state.domain === TRANSITION_DOMAINS.PHYSICAL || (Array.isArray(state.vector) && state.siUnits)) {
            throw new TypeError('DigitalAppTransitionModel cannot ingest physical SI dynamical states; keep physical and digital representations distinct');
        }
    }
}

function normalizeDigitalState(state) {
    assertDigitalState(state);
    if (typeof state === 'string') {
        return {
            screen: state,
            route: null,
            focusedWidget: null,
            domStateHash: null,
            appFlags: {},
        };
    }
    const base = {
        screen: state.screen ?? null,
        route: state.route ?? null,
        focusedWidget: state.focusedWidget ?? null,
        domStateHash: state.domStateHash ?? null,
        appFlags: state.appFlags && typeof state.appFlags === 'object' ? deepClone(state.appFlags) : {},
    };
    for (const [k, v] of Object.entries(state)) {
        if (!(k in base) && v !== undefined) {
            base[k] = deepClone(v);
        }
    }
    return base;
}

function normalizeDigitalAction(action) {
    if (action === null || action === undefined) {
        throw new TypeError('DigitalAppTransitionModel requires a non-null action');
    }
    if (typeof action === 'string') {
        return { type: 'action', name: action };
    }
    if (typeof action !== 'object' || Array.isArray(action)) {
        throw new TypeError('DigitalAppTransitionModel action must be a string or plain object');
    }
    return deepClone(action);
}

/**
 * Partially-observed finite/attributed transition graph for ComputaCo-style
 * desktop, web, and CLI applications.
 */
export class DigitalAppTransitionModel {
    constructor(options = {}) {
        this.domain = TRANSITION_DOMAINS.DIGITAL;
        this.representation = 'discrete_attributed_graph';
        this.name = options.name ?? 'digital-app-model';
        this.priorAlpha = Math.max(1e-3, Number(options.priorAlpha ?? 1.0));

        /** @type {Map<string, object>} */
        this.states = new Map();
        /** @type {Map<string, object>} */
        this.actions = new Map();
        /** @type {Map<string, Set<string>>} stateKey -> allowed/declared actionKeys */
        this.availableActionsByState = new Map();
        /** @type {Map<string, object>} pairKey -> transition statistics */
        this.transitions = new Map();
        /** @type {Set<string>} */
        this.trainingTraceFingerprints = new Set();
        /** @type {Set<string>} */
        this.trainingTransitionFingerprints = new Set();
        this.totalObservations = 0;

        if (Array.isArray(options.initialStates)) {
            for (const s of options.initialStates) this.registerState(s);
        }
        if (Array.isArray(options.knownActions)) {
            for (const a of options.knownActions) this.registerAction(a);
        }
    }

    stateKey(state) {
        const norm = normalizeDigitalState(state);
        return `dig:${canonicalJson(norm)}`;
    }

    actionKey(action) {
        const norm = normalizeDigitalAction(action);
        return `act:${canonicalJson(norm)}`;
    }

    _pairKey(sKey, aKey) {
        return `${sKey}==> ${aKey}`;
    }

    registerState(state, availableActions = null) {
        const norm = normalizeDigitalState(state);
        const sKey = `dig:${canonicalJson(norm)}`;
        if (!this.states.has(sKey)) {
            this.states.set(sKey, norm);
        }
        if (Array.isArray(availableActions)) {
            let set = this.availableActionsByState.get(sKey);
            if (!set) {
                set = new Set();
                this.availableActionsByState.set(sKey, set);
            }
            for (const act of availableActions) {
                const aKey = this.registerAction(act);
                set.add(aKey);
            }
        }
        return sKey;
    }

    registerAction(action) {
        const norm = normalizeDigitalAction(action);
        const aKey = `act:${canonicalJson(norm)}`;
        if (!this.actions.has(aKey)) {
            this.actions.set(aKey, norm);
        }
        return aKey;
    }

    /**
     * Record an empirical digital transition observation.
     */
    observeTransition({
        fromState,
        action,
        toState,
        observables = null,
        latencyMs = null,
        timestamp = null,
        recordFingerprint = true,
    }) {
        const fromNorm = normalizeDigitalState(fromState);
        const actNorm = normalizeDigitalAction(action);
        const toNorm = normalizeDigitalState(toState);

        const fromKey = this.registerState(fromNorm);
        const actKey = this.registerAction(actNorm);
        const toKey = this.registerState(toNorm);

        let avail = this.availableActionsByState.get(fromKey);
        if (!avail) {
            avail = new Set();
            this.availableActionsByState.set(fromKey, avail);
        }
        avail.add(actKey);

        const pKey = this._pairKey(fromKey, actKey);
        let entry = this.transitions.get(pKey);
        if (!entry) {
            entry = {
                fromStateKey: fromKey,
                actionKey: actKey,
                totalCount: 0,
                outcomes: new Map(),
                lastObservedAt: null,
            };
            this.transitions.set(pKey, entry);
        }

        entry.totalCount += 1;
        entry.lastObservedAt = timestamp ?? new Date().toISOString();

        let outcome = entry.outcomes.get(toKey);
        if (!outcome) {
            outcome = {
                toStateKey: toKey,
                toState: toNorm,
                count: 0,
                latencyCount: 0,
                latencySum: 0,
                latencyMin: Infinity,
                latencyMax: -Infinity,
                observablesSamples: [],
                lastTimestamp: null,
            };
            entry.outcomes.set(toKey, outcome);
        }
        outcome.count += 1;
        outcome.lastTimestamp = entry.lastObservedAt;

        if (typeof latencyMs === 'number' && Number.isFinite(latencyMs) && latencyMs >= 0) {
            outcome.latencyCount += 1;
            outcome.latencySum += latencyMs;
            if (latencyMs < outcome.latencyMin) outcome.latencyMin = latencyMs;
            if (latencyMs > outcome.latencyMax) outcome.latencyMax = latencyMs;
        }
        if (observables !== null && observables !== undefined) {
            if (outcome.observablesSamples.length < 16) {
                outcome.observablesSamples.push(deepClone(observables));
            }
        }

        this.totalObservations += 1;
        const fp = fingerprintTransition({
            fromState: fromNorm,
            action: actNorm,
            toState: toNorm,
            ...(observables !== null && observables !== undefined ? { observables } : {}),
        });
        if (recordFingerprint) {
            this.trainingTransitionFingerprints.add(fp);
        }

        return {
            fromKey,
            actionKey: actKey,
            toKey,
            count: outcome.count,
            totalForPair: entry.totalCount,
            fingerprint: fp,
        };
    }

    /**
     * Observe a full trace (sequence of transitions) and record its SHA-256 fingerprint.
     */
    observeTrace(trace, { recordFingerprint = true } = {}) {
        const transitions = Array.isArray(trace) ? trace : (trace?.transitions ?? []);
        const normalizedForHash = [];
        const results = [];
        for (const tr of transitions) {
            const fromNorm = normalizeDigitalState(tr.fromState);
            const actNorm = normalizeDigitalAction(tr.action);
            const toNorm = normalizeDigitalState(tr.toState);
            normalizedForHash.push({
                fromState: fromNorm,
                action: actNorm,
                toState: toNorm,
                ...(tr.observables !== undefined && tr.observables !== null ? { observables: tr.observables } : {}),
            });
            results.push(this.observeTransition({ ...tr, recordFingerprint }));
        }
        const traceFp = fingerprintTrace(normalizedForHash);
        if (recordFingerprint) {
            this.trainingTraceFingerprints.add(traceFp);
        }
        return { traceFingerprint: traceFp, transitionCount: results.length, results };
    }

    /**
     * Predict next-state distribution, Shannon entropy (bits), epistemic uncertainty [0,1], and known flag.
     */
    predict(state, action) {
        const fromKey = this.stateKey(state);
        const actKey = this.actionKey(action);
        const pKey = this._pairKey(fromKey, actKey);
        const entry = this.transitions.get(pKey);

        const maxSupport = Math.max(2, this.states.size);
        const priorMaxEntropy = round6(log2(maxSupport));

        if (!entry || entry.totalCount === 0) {
            return {
                domain: this.domain,
                stateKey: fromKey,
                actionKey: actKey,
                known: false,
                observations: 0,
                distribution: [],
                mostLikely: null,
                entropy: priorMaxEntropy,
                aleatoricEntropy: 0,
                epistemicUncertainty: 1.0,
            };
        }

        const total = entry.totalCount;
        const distribution = [];
        let shannon = 0;
        for (const outcome of entry.outcomes.values()) {
            const prob = outcome.count / total;
            if (prob > 0) shannon -= prob * log2(prob);
            distribution.push({
                toStateKey: outcome.toStateKey,
                toState: deepClone(outcome.toState),
                probability: round6(prob),
                count: outcome.count,
                meanLatencyMs: outcome.latencyCount > 0 ? round6(outcome.latencySum / outcome.latencyCount) : null,
                minLatencyMs: outcome.latencyCount > 0 ? outcome.latencyMin : null,
                maxLatencyMs: outcome.latencyCount > 0 ? outcome.latencyMax : null,
                observablesSummary: outcome.observablesSamples.length > 0
                    ? deepClone(outcome.observablesSamples[outcome.observablesSamples.length - 1])
                    : null,
            });
        }
        distribution.sort((a, b) => b.probability - a.probability || (a.toStateKey < b.toStateKey ? -1 : 1));

        // Dirichlet concentration epistemic uncertainty:
        // Strictly 1.0 when unobserved, decays monotonically with consistent observations,
        // and stays elevated when multiple distinct outcomes have been seen.
        const kEffective = Math.max(2, entry.outcomes.size + 1);
        const priorMass = this.priorAlpha * kEffective;
        const epistemic = clamp(priorMass / (total + priorMass), 0, 1);

        return {
            domain: this.domain,
            stateKey: fromKey,
            actionKey: actKey,
            known: true,
            observations: total,
            distribution,
            mostLikely: distribution[0] ?? null,
            entropy: round6(Math.max(0, shannon)),
            aleatoricEntropy: round6(Math.max(0, shannon)),
            epistemicUncertainty: round6(epistemic),
        };
    }

    epistemicUncertainty(state, action) {
        return this.predict(state, action).epistemicUncertainty;
    }

    /**
     * Enumerate known (state, action) pairs that have zero empirical observations.
     */
    getUnexploredEdges(candidateActions = null) {
        const actionsToCheck = Array.isArray(candidateActions) && candidateActions.length > 0
            ? candidateActions.map(a => ({ key: this.actionKey(a), action: normalizeDigitalAction(a) }))
            : [...this.actions.entries()].map(([key, action]) => ({ key, action }));

        const unexplored = [];
        for (const [sKey, sObj] of this.states.entries()) {
            const declared = this.availableActionsByState.get(sKey);
            const acts = candidateActions
                ? actionsToCheck
                : (declared && declared.size > 0
                    ? [...declared].map(k => ({ key: k, action: this.actions.get(k) })).filter(x => x.action)
                    : actionsToCheck);
            for (const { key: aKey, action } of acts) {
                const pKey = this._pairKey(sKey, aKey);
                const entry = this.transitions.get(pKey);
                if (!entry || entry.totalCount === 0) {
                    unexplored.push({
                        stateKey: sKey,
                        actionKey: aKey,
                        state: deepClone(sObj),
                        action: deepClone(action),
                    });
                }
            }
        }
        return unexplored;
    }

    /**
     * Diff this learned model's predictions against reference transitions or a reference DigitalAppTransitionModel.
     */
    diffAgainstReference(refTransitions) {
        let refList = [];
        if (refTransitions instanceof DigitalAppTransitionModel) {
            for (const entry of refTransitions.transitions.values()) {
                const fromState = refTransitions.states.get(entry.fromStateKey);
                const action = refTransitions.actions.get(entry.actionKey);
                let top = null;
                for (const out of entry.outcomes.values()) {
                    if (!top || out.count > top.count) top = out;
                }
                if (fromState && action && top) {
                    refList.push({ fromState, action, toState: top.toState });
                }
            }
        } else if (Array.isArray(refTransitions)) {
            refList = refTransitions;
        } else {
            throw new TypeError('diffAgainstReference expects an array of transitions or a DigitalAppTransitionModel');
        }

        let matched = 0;
        let mismatched = 0;
        let missingInModel = 0;
        const disagreements = [];
        const refPairKeys = new Set();

        for (const ref of refList) {
            const pred = this.predict(ref.fromState, ref.action);
            const expectedToKey = this.stateKey(ref.toState);
            const pKey = this._pairKey(pred.stateKey, pred.actionKey);
            refPairKeys.add(pKey);

            if (!pred.known) {
                missingInModel += 1;
                disagreements.push({
                    fromState: normalizeDigitalState(ref.fromState),
                    action: normalizeDigitalAction(ref.action),
                    expectedToState: normalizeDigitalState(ref.toState),
                    predictedToState: null,
                    predictedProb: 0,
                    reason: 'unobserved_transition',
                });
                continue;
            }

            const topKey = pred.mostLikely?.toStateKey ?? null;
            const expectedEntry = pred.distribution.find(d => d.toStateKey === expectedToKey);
            if (topKey === expectedToKey) {
                matched += 1;
            } else {
                mismatched += 1;
                disagreements.push({
                    fromState: normalizeDigitalState(ref.fromState),
                    action: normalizeDigitalAction(ref.action),
                    expectedToState: normalizeDigitalState(ref.toState),
                    predictedToState: pred.mostLikely?.toState ?? null,
                    predictedProb: expectedEntry?.probability ?? 0,
                    reason: 'predicted_state_mismatch',
                });
            }
        }

        let extraInModel = 0;
        for (const pKey of this.transitions.keys()) {
            if (!refPairKeys.has(pKey)) extraInModel += 1;
        }

        const total = refList.length;
        return {
            totalReferenceTransitions: total,
            matched,
            mismatched,
            missingInModel,
            extraInModel,
            accuracy: total > 0 ? round6(matched / total) : 1.0,
            disagreements,
        };
    }

    getTrainingFingerprints() {
        return {
            traces: [...this.trainingTraceFingerprints],
            transitions: [...this.trainingTransitionFingerprints],
        };
    }

    listKnownPairs() {
        const pairs = [];
        for (const entry of this.transitions.values()) {
            pairs.push({
                stateKey: entry.fromStateKey,
                actionKey: entry.actionKey,
                state: deepClone(this.states.get(entry.fromStateKey)),
                action: deepClone(this.actions.get(entry.actionKey)),
                observations: entry.totalCount,
            });
        }
        return pairs;
    }

    save() {
        return {
            schemaVersion: 'commandagi.digital-transition-model.v1',
            domain: this.domain,
            representation: this.representation,
            name: this.name,
            priorAlpha: this.priorAlpha,
            totalObservations: this.totalObservations,
            states: [...this.states.entries()],
            actions: [...this.actions.entries()],
            availableActionsByState: [...this.availableActionsByState.entries()].map(([k, set]) => [k, [...set]]),
            transitions: [...this.transitions.entries()].map(([pKey, entry]) => [
                pKey,
                {
                    fromStateKey: entry.fromStateKey,
                    actionKey: entry.actionKey,
                    totalCount: entry.totalCount,
                    lastObservedAt: entry.lastObservedAt,
                    outcomes: [...entry.outcomes.entries()].map(([toKey, o]) => [
                        toKey,
                        {
                            ...o,
                            latencyMin: Number.isFinite(o.latencyMin) ? o.latencyMin : null,
                            latencyMax: Number.isFinite(o.latencyMax) ? o.latencyMax : null,
                        },
                    ]),
                },
            ]),
            trainingTraceFingerprints: [...this.trainingTraceFingerprints],
            trainingTransitionFingerprints: [...this.trainingTransitionFingerprints],
        };
    }

    load(snapshot) {
        if (!snapshot || snapshot.domain !== TRANSITION_DOMAINS.DIGITAL) {
            throw new TypeError('Invalid DigitalAppTransitionModel snapshot');
        }
        this.name = snapshot.name ?? this.name;
        this.priorAlpha = snapshot.priorAlpha ?? this.priorAlpha;
        this.totalObservations = snapshot.totalObservations ?? 0;
        this.states = new Map(deepClone(snapshot.states ?? []));
        this.actions = new Map(deepClone(snapshot.actions ?? []));
        this.availableActionsByState = new Map(
            (snapshot.availableActionsByState ?? []).map(([k, arr]) => [k, new Set(arr)])
        );
        this.transitions = new Map(
            (snapshot.transitions ?? []).map(([pKey, entry]) => [
                pKey,
                {
                    fromStateKey: entry.fromStateKey,
                    actionKey: entry.actionKey,
                    totalCount: entry.totalCount,
                    lastObservedAt: entry.lastObservedAt,
                    outcomes: new Map(
                        (entry.outcomes ?? []).map(([toKey, o]) => [
                            toKey,
                            {
                                ...deepClone(o),
                                latencyMin: o.latencyMin === null ? Infinity : o.latencyMin,
                                latencyMax: o.latencyMax === null ? -Infinity : o.latencyMax,
                            },
                        ])
                    ),
                },
            ])
        );
        this.trainingTraceFingerprints = new Set(snapshot.trainingTraceFingerprints ?? []);
        this.trainingTransitionFingerprints = new Set(snapshot.trainingTransitionFingerprints ?? []);
        return this;
    }

    clone() {
        return new DigitalAppTransitionModel().load(this.save());
    }
}

// ============================================================================
// PhysicalTransitionAdapter (Continuous SI Dynamics & Parameter Ensemble)
// ============================================================================

function extractPhysicalVector(input, names = null, label = 'state') {
    if (input === null || input === undefined) {
        throw new TypeError(`PhysicalTransitionAdapter requires a non-null continuous ${label}`);
    }
    if (typeof input === 'object' && !Array.isArray(input) && !ArrayBuffer.isView(input)) {
        if (input.domain === TRANSITION_DOMAINS.DIGITAL || input.screen !== undefined || input.domStateHash !== undefined) {
            throw new TypeError(`PhysicalTransitionAdapter rejects digital GUI ${label}s; keep Newtonian SI dynamics distinct from UI state graphs`);
        }
        if (Array.isArray(input.vector) || ArrayBuffer.isView(input.vector)) {
            return Array.from(input.vector, Number);
        }
        if (Array.isArray(names) && names.length > 0 && names.every(n => typeof input[n] === 'number')) {
            return names.map(n => Number(input[n]));
        }
        if (typeof input.value === 'number') {
            return [Number(input.value)];
        }
        throw new TypeError(`PhysicalTransitionAdapter could not extract continuous numeric vector from ${label}`);
    }
    if (typeof input === 'number' && Number.isFinite(input)) {
        return [input];
    }
    if (Array.isArray(input) || ArrayBuffer.isView(input)) {
        const vec = Array.from(input, Number);
        if (!vec.every(Number.isFinite)) {
            throw new TypeError(`PhysicalTransitionAdapter ${label} vector must contain only finite numbers`);
        }
        return vec;
    }
    throw new TypeError(`PhysicalTransitionAdapter invalid continuous ${label}`);
}

/**
 * Wraps a continuous physical simulator / ensemble of physical parameter hypotheses {theta^(k)}
 * under the exact same TransitionSystemInterface while preserving continuous SI state vectors
 * and metadata.
 */
export class PhysicalTransitionAdapter {
    constructor(options = {}) {
        if (typeof options.stepFn !== 'function') {
            throw new TypeError('PhysicalTransitionAdapter requires a stepFn(stateVec, actionVec, params, dt) function');
        }
        this.domain = TRANSITION_DOMAINS.PHYSICAL;
        this.representation = 'continuous_si_dynamics';
        this.name = options.name ?? 'physical-transition-adapter';
        this.stepFn = options.stepFn;
        this.dt = Math.max(1e-6, Number(options.dt ?? 0.01));
        this.stateNames = Array.isArray(options.stateNames) ? [...options.stateNames] : [];
        this.stateUnits = Array.isArray(options.stateUnits) ? [...options.stateUnits] : [];
        this.actionNames = Array.isArray(options.actionNames) ? [...options.actionNames] : [];
        this.actionUnits = Array.isArray(options.actionUnits) ? [...options.actionUnits] : [];
        this.parameterUnits = deepClone(options.parameterUnits ?? {});
        this.stateBinResolution = Math.max(1e-6, Number(options.stateBinResolution ?? 0.05));
        this.actionBinResolution = Math.max(1e-6, Number(options.actionBinResolution ?? 0.05));
        this.observationNoiseStd = Math.max(1e-6, Number(options.observationNoiseStd ?? 0.02));
        this.uncertaintyScale = Math.max(1e-6, Number(options.uncertaintyScale ?? 0.1));
        this.priorRegionMass = Math.max(1e-3, Number(options.priorRegionMass ?? 1.0));

        const rawEnsemble = Array.isArray(options.ensemble) && options.ensemble.length > 0
            ? options.ensemble
            : [{ id: 'nominal', params: {}, weight: 1.0 }];

        this.ensemble = rawEnsemble.map((h, idx) => {
            const hasParamsField = h && typeof h === 'object' && h.params && typeof h.params === 'object';
            return {
                id: h?.id ?? `hyp-${idx}`,
                params: deepClone(hasParamsField ? h.params : h),
                weight: Number.isFinite(h?.weight) && h.weight > 0 ? Number(h.weight) : 1.0,
            };
        });
        this._normalizeWeights();

        /** @type {Map<string, { stateKey, actionKey, state, action, observations, lastInnovationNorm }>} */
        this.visitedRegions = new Map();
        /** @type {Map<string, object>} */
        this.knownStates = new Map();
        /** @type {Map<string, object>} */
        this.knownActions = new Map();
        this.trainingTraceFingerprints = new Set();
        this.trainingTransitionFingerprints = new Set();
        this.totalObservations = 0;
    }

    _normalizeWeights() {
        let sum = 0;
        for (const h of this.ensemble) sum += h.weight;
        if (!(sum > 0)) {
            const u = 1 / this.ensemble.length;
            for (const h of this.ensemble) h.weight = u;
        } else {
            for (const h of this.ensemble) h.weight /= sum;
        }
    }

    _wrapState(vec, t = null) {
        return {
            domain: this.domain,
            vector: vec.map(Number),
            stateNames: [...this.stateNames],
            siUnits: [...this.stateUnits],
            dt: this.dt,
            ...(t !== null ? { t } : {}),
        };
    }

    _wrapAction(vec) {
        return {
            domain: this.domain,
            vector: vec.map(Number),
            actionNames: [...this.actionNames],
            siUnits: [...this.actionUnits],
        };
    }

    _quantizeVector(vec, resolution) {
        return vec.map(v => Math.round(v / resolution));
    }

    stateKey(state) {
        const vec = extractPhysicalVector(state, this.stateNames, 'state');
        const q = this._quantizeVector(vec, this.stateBinResolution);
        return `phys:s:${q.join(',')}`;
    }

    actionKey(action) {
        const vec = extractPhysicalVector(action, this.actionNames, 'action');
        const q = this._quantizeVector(vec, this.actionBinResolution);
        return `phys:a:${q.join(',')}`;
    }

    _pairKey(sKey, aKey) {
        return `${sKey}==> ${aKey}`;
    }

    registerProbeState(state) {
        const vec = extractPhysicalVector(state, this.stateNames, 'state');
        const sKey = this.stateKey(vec);
        this.knownStates.set(sKey, this._wrapState(vec));
        return sKey;
    }

    registerProbeAction(action) {
        const vec = extractPhysicalVector(action, this.actionNames, 'action');
        const aKey = this.actionKey(vec);
        this.knownActions.set(aKey, this._wrapAction(vec));
        return aKey;
    }

    _stepHypothesis(stateVec, actionVec, hypothesis, dt, steps = 1) {
        let cur = stateVec.slice();
        let lastObs = null;
        for (let i = 0; i < steps; i++) {
            const out = this.stepFn(cur, actionVec, hypothesis.params, dt);
            if (Array.isArray(out) || ArrayBuffer.isView(out)) {
                cur = Array.from(out, Number);
            } else if (out && typeof out === 'object' && (Array.isArray(out.nextState) || ArrayBuffer.isView(out.nextState))) {
                cur = Array.from(out.nextState, Number);
                lastObs = out.observables ?? null;
            } else {
                throw new TypeError('PhysicalTransitionAdapter stepFn must return numeric vector or { nextState, observables }');
            }
        }
        return { nextState: cur, observables: lastObs };
    }

    /**
     * Predict continuous next state across the physical parameter ensemble, returning
     * both unified TransitionSystemInterface fields and full SI continuous predictions.
     */
    predict(state, action, { dt = this.dt, steps = 1 } = {}) {
        const sVec = extractPhysicalVector(state, this.stateNames, 'state');
        const aVec = extractPhysicalVector(action, this.actionNames, 'action');
        const sKey = this.stateKey(sVec);
        const aKey = this.actionKey(aVec);
        const pKey = this._pairKey(sKey, aKey);
        const region = this.visitedRegions.get(pKey);
        const dim = sVec.length;

        const ensemblePredictions = [];
        const meanState = new Array(dim).fill(0);
        const minState = new Array(dim).fill(Infinity);
        const maxState = new Array(dim).fill(-Infinity);
        const binMap = new Map();

        for (const h of this.ensemble) {
            const { nextState, observables } = this._stepHypothesis(sVec, aVec, h, dt, steps);
            ensemblePredictions.push({
                hypothesisId: h.id,
                weight: round6(h.weight),
                nextState,
                observables,
            });
            for (let d = 0; d < dim; d++) {
                meanState[d] += h.weight * nextState[d];
                if (nextState[d] < minState[d]) minState[d] = nextState[d];
                if (nextState[d] > maxState[d]) maxState[d] = nextState[d];
            }
            const toKey = this.stateKey(nextState);
            let bucket = binMap.get(toKey);
            if (!bucket) {
                bucket = { toStateKey: toKey, probability: 0, weightedSum: new Array(dim).fill(0), count: 0 };
                binMap.set(toKey, bucket);
            }
            bucket.probability += h.weight;
            bucket.count += 1;
            for (let d = 0; d < dim; d++) bucket.weightedSum[d] += h.weight * nextState[d];
        }

        const varState = new Array(dim).fill(0);
        for (let i = 0; i < this.ensemble.length; i++) {
            const w = this.ensemble[i].weight;
            const ns = ensemblePredictions[i].nextState;
            for (let d = 0; d < dim; d++) {
                const diff = ns[d] - meanState[d];
                varState[d] += w * diff * diff;
            }
        }
        const stdState = varState.map(v => Math.sqrt(Math.max(0, v)));
        const rmsSpread = Math.sqrt(varState.reduce((acc, v) => acc + v, 0) / Math.max(1, dim));

        const distribution = [];
        let binEntropy = 0;
        for (const b of binMap.values()) {
            const p = b.probability;
            if (p > 0) binEntropy -= p * log2(p);
            const centroid = b.weightedSum.map(v => (p > 0 ? v / p : 0));
            distribution.push({
                toStateKey: b.toStateKey,
                toState: this._wrapState(centroid),
                probability: round6(p),
                count: b.count,
            });
        }
        distribution.sort((a, b) => b.probability - a.probability);

        // Combine ensemble disagreement (physical epistemic uncertainty across parameter hypotheses)
        // with region visitation novelty so both high-sensitivity and unvisited regions rank accurately.
        const disagreementScore = 1 - Math.exp(-rmsSpread / this.uncertaintyScale);
        const obsCount = region?.observations ?? 0;
        const noveltyScore = this.priorRegionMass / (obsCount + this.priorRegionMass);
        const epistemic = clamp(0.75 * disagreementScore + 0.25 * noveltyScore, 0, 1);

        // Non-negative predictive entropy proxy (bits): discrete bin entropy + continuous spread term
        const continuousEntropyBits = 0.5 * log2(1 + (rmsSpread * rmsSpread) / (this.observationNoiseStd * this.observationNoiseStd));
        const entropy = round6(Math.max(0, binEntropy + continuousEntropyBits));

        return {
            domain: this.domain,
            representation: this.representation,
            stateKey: sKey,
            actionKey: aKey,
            known: obsCount > 0,
            observations: obsCount,
            distribution,
            mostLikely: {
                toStateKey: this.stateKey(meanState),
                toState: this._wrapState(meanState),
                probability: distribution[0]?.probability ?? 1.0,
            },
            continuousPrediction: {
                meanState: meanState.map(round6),
                stdState: stdState.map(round6),
                varState: varState.map(round6),
                minState: minState.map(round6),
                maxState: maxState.map(round6),
                rmsSpread: round6(rmsSpread),
                stateNames: [...this.stateNames],
                siUnits: [...this.stateUnits],
                dt: dt * steps,
            },
            ensemblePredictions,
            entropy,
            epistemicUncertainty: round6(epistemic),
        };
    }

    epistemicUncertainty(state, action) {
        return this.predict(state, action).epistemicUncertainty;
    }

    /**
     * Incorporate an empirical continuous physical transition and perform Bayesian
     * likelihood reweighting over the ensemble of physical parameter hypotheses.
     */
    observeTransition({
        fromState,
        action,
        toState,
        observables = null,
        dt = this.dt,
        steps = 1,
        timestamp = null,
        recordFingerprint = true,
    }) {
        const sVec = extractPhysicalVector(fromState, this.stateNames, 'fromState');
        const aVec = extractPhysicalVector(action, this.actionNames, 'action');
        const nextVec = extractPhysicalVector(toState, this.stateNames, 'toState');

        const sKey = this.registerProbeState(sVec);
        const aKey = this.registerProbeAction(aVec);
        const toKey = this.registerProbeState(nextVec);
        const pKey = this._pairKey(sKey, aKey);

        const priorPred = this.predict(sVec, aVec, { dt, steps });
        let innovSq = 0;
        for (let d = 0; d < nextVec.length; d++) {
            const err = nextVec[d] - priorPred.continuousPrediction.meanState[d];
            innovSq += err * err;
        }
        const innovationNorm = Math.sqrt(innovSq / Math.max(1, nextVec.length));

        // Bayesian log-likelihood update across ensemble hypotheses
        const inv2Sigma2 = 1 / (2 * this.observationNoiseStd * this.observationNoiseStd);
        const logWeights = new Array(this.ensemble.length);
        let maxLogW = -Infinity;
        for (let i = 0; i < this.ensemble.length; i++) {
            const h = this.ensemble[i];
            const { nextState: predVec } = this._stepHypothesis(sVec, aVec, h, dt, steps);
            let sqErr = 0;
            for (let d = 0; d < nextVec.length; d++) {
                const diff = nextVec[d] - predVec[d];
                sqErr += diff * diff;
            }
            const lw = Math.log(Math.max(1e-15, h.weight)) - sqErr * inv2Sigma2;
            logWeights[i] = lw;
            if (lw > maxLogW) maxLogW = lw;
        }

        let sumExp = 0;
        for (let i = 0; i < this.ensemble.length; i++) {
            const w = Math.exp(logWeights[i] - maxLogW);
            this.ensemble[i].weight = Math.max(1e-12, w);
            sumExp += this.ensemble[i].weight;
        }
        let sumSqW = 0;
        for (const h of this.ensemble) {
            h.weight /= sumExp;
            sumSqW += h.weight * h.weight;
        }
        const effectiveSampleSize = sumSqW > 0 ? 1 / sumSqW : 0;

        let region = this.visitedRegions.get(pKey);
        if (!region) {
            region = {
                stateKey: sKey,
                actionKey: aKey,
                state: this._wrapState(sVec),
                action: this._wrapAction(aVec),
                observations: 0,
                lastObservedAt: null,
                lastInnovationNorm: innovationNorm,
            };
            this.visitedRegions.set(pKey, region);
        }
        region.observations += 1;
        region.lastObservedAt = timestamp ?? new Date().toISOString();
        region.lastInnovationNorm = round6(innovationNorm);

        this.totalObservations += 1;
        const fp = fingerprintTransition({
            fromState: sVec,
            action: aVec,
            toState: nextVec,
            ...(observables !== null && observables !== undefined ? { observables } : {}),
        });
        if (recordFingerprint) {
            this.trainingTransitionFingerprints.add(fp);
        }

        const posterior = this.getPosteriorSummary();
        return {
            fromKey: sKey,
            actionKey: aKey,
            toKey,
            innovationNorm: round6(innovationNorm),
            effectiveSampleSize: round6(effectiveSampleSize),
            posteriorMean: posterior.mean,
            posteriorStd: posterior.std,
            fingerprint: fp,
        };
    }

    observeTrace(trace, { recordFingerprint = true } = {}) {
        const transitions = Array.isArray(trace) ? trace : (trace?.transitions ?? []);
        const normalized = [];
        const results = [];
        for (const tr of transitions) {
            const sVec = extractPhysicalVector(tr.fromState, this.stateNames, 'fromState');
            const aVec = extractPhysicalVector(tr.action, this.actionNames, 'action');
            const toVec = extractPhysicalVector(tr.toState, this.stateNames, 'toState');
            normalized.push({
                fromState: sVec,
                action: aVec,
                toState: toVec,
                ...(tr.observables !== undefined && tr.observables !== null ? { observables: tr.observables } : {}),
            });
            results.push(this.observeTransition({ ...tr, recordFingerprint }));
        }
        const traceFp = fingerprintTrace(normalized);
        if (recordFingerprint) {
            this.trainingTraceFingerprints.add(traceFp);
        }
        return { traceFingerprint: traceFp, transitionCount: results.length, results };
    }

    /**
     * Posterior weighted mean and std over continuous physical parameters in the ensemble.
     */
    getPosteriorSummary() {
        const paramKeys = new Set();
        for (const h of this.ensemble) {
            for (const [k, v] of Object.entries(h.params)) {
                if (typeof v === 'number' && Number.isFinite(v)) paramKeys.add(k);
            }
        }
        const mean = {};
        const std = {};
        for (const k of paramKeys) {
            let m = 0;
            for (const h of this.ensemble) m += h.weight * (h.params[k] ?? 0);
            let v = 0;
            for (const h of this.ensemble) {
                const d = (h.params[k] ?? 0) - m;
                v += h.weight * d * d;
            }
            mean[k] = round6(m);
            std[k] = round6(Math.sqrt(Math.max(0, v)));
        }
        return {
            domain: this.domain,
            parameterUnits: deepClone(this.parameterUnits),
            mean,
            std,
            weights: this.ensemble.map(h => ({ id: h.id, weight: round6(h.weight), params: deepClone(h.params) })),
        };
    }

    getTrainingFingerprints() {
        return {
            traces: [...this.trainingTraceFingerprints],
            transitions: [...this.trainingTransitionFingerprints],
        };
    }

    listKnownPairs() {
        return [...this.visitedRegions.values()].map(r => deepClone(r));
    }

    save() {
        return {
            schemaVersion: 'commandagi.physical-transition-adapter.v1',
            domain: this.domain,
            representation: this.representation,
            name: this.name,
            dt: this.dt,
            stateNames: [...this.stateNames],
            stateUnits: [...this.stateUnits],
            actionNames: [...this.actionNames],
            actionUnits: [...this.actionUnits],
            parameterUnits: deepClone(this.parameterUnits),
            stateBinResolution: this.stateBinResolution,
            actionBinResolution: this.actionBinResolution,
            observationNoiseStd: this.observationNoiseStd,
            uncertaintyScale: this.uncertaintyScale,
            priorRegionMass: this.priorRegionMass,
            ensemble: deepClone(this.ensemble),
            visitedRegions: [...this.visitedRegions.entries()],
            knownStates: [...this.knownStates.entries()],
            knownActions: [...this.knownActions.entries()],
            trainingTraceFingerprints: [...this.trainingTraceFingerprints],
            trainingTransitionFingerprints: [...this.trainingTransitionFingerprints],
            totalObservations: this.totalObservations,
        };
    }

    load(snapshot) {
        if (!snapshot || snapshot.domain !== TRANSITION_DOMAINS.PHYSICAL) {
            throw new TypeError('Invalid PhysicalTransitionAdapter snapshot');
        }
        this.name = snapshot.name ?? this.name;
        this.dt = snapshot.dt ?? this.dt;
        this.stateNames = [...(snapshot.stateNames ?? this.stateNames)];
        this.stateUnits = [...(snapshot.stateUnits ?? this.stateUnits)];
        this.actionNames = [...(snapshot.actionNames ?? this.actionNames)];
        this.actionUnits = [...(snapshot.actionUnits ?? this.actionUnits)];
        this.parameterUnits = deepClone(snapshot.parameterUnits ?? {});
        this.stateBinResolution = snapshot.stateBinResolution ?? this.stateBinResolution;
        this.actionBinResolution = snapshot.actionBinResolution ?? this.actionBinResolution;
        this.observationNoiseStd = snapshot.observationNoiseStd ?? this.observationNoiseStd;
        this.uncertaintyScale = snapshot.uncertaintyScale ?? this.uncertaintyScale;
        this.priorRegionMass = snapshot.priorRegionMass ?? this.priorRegionMass;
        this.ensemble = deepClone(snapshot.ensemble ?? []);
        this._normalizeWeights();
        this.visitedRegions = new Map(deepClone(snapshot.visitedRegions ?? []));
        this.knownStates = new Map(deepClone(snapshot.knownStates ?? []));
        this.knownActions = new Map(deepClone(snapshot.knownActions ?? []));
        this.trainingTraceFingerprints = new Set(snapshot.trainingTraceFingerprints ?? []);
        this.trainingTransitionFingerprints = new Set(snapshot.trainingTransitionFingerprints ?? []);
        this.totalObservations = snapshot.totalObservations ?? 0;
        return this;
    }

    clone() {
        return new PhysicalTransitionAdapter({ stepFn: this.stepFn }).load(this.save());
    }
}

// ============================================================================
// CoupledPhysicalDigitalBridge (Physical-Keyboard -> Digital-OS Bridge)
// ============================================================================

/**
 * Composes a PhysicalTransitionAdapter and a DigitalAppTransitionModel via an explicit
 * transduction bridgeFn(physicalTransition, digitalState) -> digitalAction | null,
 * keeping continuous physical state and discrete GUI state strictly separated in
 * `{ physical, digital }`.
 */
export class CoupledPhysicalDigitalBridge {
    constructor({ physical, digital, bridgeFn, name = 'coupled-physical-digital-bridge' }) {
        if (!(physical instanceof PhysicalTransitionAdapter)) {
            throw new TypeError('CoupledPhysicalDigitalBridge requires a PhysicalTransitionAdapter');
        }
        if (!(digital instanceof DigitalAppTransitionModel)) {
            throw new TypeError('CoupledPhysicalDigitalBridge requires a DigitalAppTransitionModel');
        }
        if (typeof bridgeFn !== 'function') {
            throw new TypeError('CoupledPhysicalDigitalBridge requires a bridgeFn(physicalOutcome, digitalState) function');
        }
        this.domain = TRANSITION_DOMAINS.COUPLED;
        this.representation = 'coupled_physical_digital';
        this.name = name;
        this.physical = physical;
        this.digital = digital;
        this.bridgeFn = bridgeFn;
        this.trainingTraceFingerprints = new Set();
        this.trainingTransitionFingerprints = new Set();
        this.observedCoupledPairs = new Map();
    }

    stateKey(state) {
        if (!state || typeof state !== 'object' || state.physical === undefined || state.digital === undefined) {
            throw new TypeError('Coupled state must be { physical, digital } keeping both domains distinct');
        }
        return `coupled:[${this.physical.stateKey(state.physical)}|${this.digital.stateKey(state.digital)}]`;
    }

    actionKey(action) {
        if (!action || typeof action !== 'object' || action.physical === undefined) {
            throw new TypeError('Coupled action must include { physical, digital? }');
        }
        const pKey = this.physical.actionKey(action.physical);
        const dKey = action.digital ? this.digital.actionKey(action.digital) : 'act:bridge_induced';
        return `coupled_act:[${pKey}|${dKey}]`;
    }

    predict(state, action) {
        const physPred = this.physical.predict(state.physical, action.physical);
        const inducedAction = action.digital ?? this.bridgeFn(
            {
                fromState: state.physical,
                action: action.physical,
                toState: physPred.continuousPrediction.meanState,
            },
            state.digital
        );

        let digPred;
        if (inducedAction) {
            digPred = this.digital.predict(state.digital, inducedAction);
        } else {
            const stayState = normalizeDigitalState(state.digital);
            digPred = {
                domain: TRANSITION_DOMAINS.DIGITAL,
                stateKey: this.digital.stateKey(stayState),
                actionKey: 'act:noop_no_actuation',
                known: true,
                observations: physPred.observations,
                distribution: [{ toStateKey: this.digital.stateKey(stayState), toState: stayState, probability: 1.0, count: 1 }],
                mostLikely: { toStateKey: this.digital.stateKey(stayState), toState: stayState, probability: 1.0 },
                entropy: 0,
                epistemicUncertainty: 0,
            };
        }

        const nextDigital = digPred.mostLikely?.toState ?? normalizeDigitalState(state.digital);
        const combinedState = {
            physical: physPred.mostLikely.toState,
            digital: nextDigital,
        };
        const combinedEpistemic = clamp(
            1 - (1 - physPred.epistemicUncertainty) * (1 - digPred.epistemicUncertainty),
            0,
            1
        );

        return {
            domain: this.domain,
            stateKey: this.stateKey(state),
            actionKey: this.actionKey(action),
            known: physPred.known && digPred.known,
            observations: Math.min(physPred.observations, digPred.observations),
            inducedDigitalAction: inducedAction ?? null,
            physicalPrediction: physPred,
            digitalPrediction: digPred,
            distribution: [
                {
                    toStateKey: this.stateKey(combinedState),
                    toState: combinedState,
                    probability: round6((physPred.mostLikely?.probability ?? 1) * (digPred.mostLikely?.probability ?? 1)),
                },
            ],
            mostLikely: {
                toStateKey: this.stateKey(combinedState),
                toState: combinedState,
                probability: round6((physPred.mostLikely?.probability ?? 1) * (digPred.mostLikely?.probability ?? 1)),
            },
            entropy: round6(physPred.entropy + digPred.entropy),
            epistemicUncertainty: round6(combinedEpistemic),
        };
    }

    epistemicUncertainty(state, action) {
        return this.predict(state, action).epistemicUncertainty;
    }

    observeTransition({ fromState, action, toState, observables = null, timestamp = null, recordFingerprint = true }) {
        const physRes = this.physical.observeTransition({
            fromState: fromState.physical,
            action: action.physical,
            toState: toState.physical,
            observables: observables?.physical ?? null,
            timestamp,
            recordFingerprint,
        });
        const inducedAction = action.digital ?? this.bridgeFn(
            { fromState: fromState.physical, action: action.physical, toState: toState.physical },
            fromState.digital
        );
        let digRes = null;
        if (inducedAction) {
            digRes = this.digital.observeTransition({
                fromState: fromState.digital,
                action: inducedAction,
                toState: toState.digital,
                observables: observables?.digital ?? null,
                timestamp,
                recordFingerprint,
            });
        }
        const sKey = this.stateKey(fromState);
        const aKey = this.actionKey(action);
        this.observedCoupledPairs.set(`${sKey}==> ${aKey}`, {
            stateKey: sKey,
            actionKey: aKey,
            state: deepClone(fromState),
            action: deepClone(action),
            observations: (this.observedCoupledPairs.get(`${sKey}==> ${aKey}`)?.observations ?? 0) + 1,
        });

        const fp = fingerprintTransition({ fromState, action, toState, observables });
        if (recordFingerprint) this.trainingTransitionFingerprints.add(fp);

        return { physical: physRes, digital: digRes, inducedDigitalAction: inducedAction ?? null, fingerprint: fp };
    }

    getTrainingFingerprints() {
        return {
            traces: [
                ...this.trainingTraceFingerprints,
                ...this.physical.trainingTraceFingerprints,
                ...this.digital.trainingTraceFingerprints,
            ],
            transitions: [
                ...this.trainingTransitionFingerprints,
                ...this.physical.trainingTransitionFingerprints,
                ...this.digital.trainingTransitionFingerprints,
            ],
        };
    }

    listKnownPairs() {
        return [...this.observedCoupledPairs.values()].map(deepClone);
    }

    save() {
        return {
            schemaVersion: 'commandagi.coupled-bridge.v1',
            domain: this.domain,
            name: this.name,
            physical: this.physical.save(),
            digital: this.digital.save(),
            trainingTraceFingerprints: [...this.trainingTraceFingerprints],
            trainingTransitionFingerprints: [...this.trainingTransitionFingerprints],
        };
    }

    load(snapshot) {
        this.name = snapshot.name ?? this.name;
        this.physical.load(snapshot.physical);
        this.digital.load(snapshot.digital);
        this.trainingTraceFingerprints = new Set(snapshot.trainingTraceFingerprints ?? []);
        this.trainingTransitionFingerprints = new Set(snapshot.trainingTransitionFingerprints ?? []);
        return this;
    }

    clone() {
        return new CoupledPhysicalDigitalBridge({
            physical: this.physical.clone(),
            digital: this.digital.clone(),
            bridgeFn: this.bridgeFn,
            name: this.name,
        });
    }
}

// ============================================================================
// Executable Behavioral Contract Verification
// ============================================================================

function statesMatch(systemDomain, predictedState, observedState, physicalTolerance = 0.1) {
    if (!predictedState || !observedState) return false;
    if (systemDomain === TRANSITION_DOMAINS.PHYSICAL) {
        const pVec = Array.isArray(predictedState) ? predictedState : predictedState.vector;
        const oVec = Array.isArray(observedState) ? observedState : observedState.vector;
        if (!Array.isArray(pVec) || !Array.isArray(oVec) || pVec.length !== oVec.length) return false;
        let sq = 0;
        for (let i = 0; i < pVec.length; i++) {
            const d = pVec[i] - oVec[i];
            sq += d * d;
        }
        return Math.sqrt(sq / Math.max(1, pVec.length)) <= physicalTolerance;
    }
    if (systemDomain === TRANSITION_DOMAINS.COUPLED) {
        return statesMatch(TRANSITION_DOMAINS.PHYSICAL, predictedState.physical, observedState.physical, physicalTolerance)
            && statesMatch(TRANSITION_DOMAINS.DIGITAL, predictedState.digital, observedState.digital);
    }
    return canonicalJson(normalizeDigitalState(predictedState)) === canonicalJson(normalizeDigitalState(observedState));
}

function ruleMatchesPrecondition(contract, rule, fromState, action) {
    if (contract.domain === TRANSITION_DOMAINS.DIGITAL) {
        const sKey = `dig:${canonicalJson(normalizeDigitalState(fromState))}`;
        const aKey = `act:${canonicalJson(normalizeDigitalAction(action))}`;
        return rule.preconditions.stateKey === sKey && rule.actionKey === aKey;
    }
    if (contract.domain === TRANSITION_DOMAINS.PHYSICAL) {
        const sVec = extractPhysicalVector(fromState, contract.metadata?.stateNames, 'fromState');
        const aVec = extractPhysicalVector(action, contract.metadata?.actionNames, 'action');
        const res = contract.metadata?.stateBinResolution ?? 0.05;
        const aRes = contract.metadata?.actionBinResolution ?? 0.05;
        const sKey = `phys:s:${sVec.map(v => Math.round(v / res)).join(',')}`;
        const aKey = `phys:a:${aVec.map(v => Math.round(v / aRes)).join(',')}`;
        return rule.preconditions.stateKey === sKey && rule.actionKey === aKey;
    }
    return canonicalJson(rule.preconditions.state) === canonicalJson(fromState)
        && canonicalJson(rule.action) === canonicalJson(action);
}

/**
 * Verify a trace against an exported Behavioral Contract.
 */
export function verifyBehavioralContract(contract, trace, { physicalTolerance = null } = {}) {
    const transitions = Array.isArray(trace) ? trace : (trace?.transitions ?? []);
    const tol = physicalTolerance ?? contract?.metadata?.physicalTolerance ?? 0.1;
    let covered = 0;
    let satisfied = 0;
    let violated = 0;
    const violations = [];

    for (let i = 0; i < transitions.length; i++) {
        const tr = transitions[i];
        const rule = (contract.rules ?? []).find(r => ruleMatchesPrecondition(contract, r, tr.fromState, tr.action));
        if (!rule) continue;
        covered += 1;

        const post = rule.expectedPostconditions;
        let ok = false;
        if (contract.domain === TRANSITION_DOMAINS.PHYSICAL && post.meanState) {
            const obsVec = extractPhysicalVector(tr.toState, contract.metadata?.stateNames, 'toState');
            const ruleTol = Math.max(tol, ...(post.tolerancePerDim ?? [0]));
            ok = statesMatch(TRANSITION_DOMAINS.PHYSICAL, post.meanState, obsVec, ruleTol);
        } else {
            const allowed = Array.isArray(post.acceptableStates) && post.acceptableStates.length > 0
                ? post.acceptableStates
                : [post.toState];
            ok = allowed.some(st => statesMatch(contract.domain, st, tr.toState, tol));
        }

        if (ok) {
            satisfied += 1;
        } else {
            violated += 1;
            violations.push({
                step: i,
                ruleId: rule.id,
                fromState: tr.fromState,
                action: tr.action,
                expected: post,
                observed: tr.toState,
                ruleConfidence: rule.confidence,
            });
        }
    }

    return {
        contractId: contract.contractId,
        version: contract.version,
        totalTransitions: transitions.length,
        covered,
        satisfied,
        violated,
        coverage: transitions.length > 0 ? round6(covered / transitions.length) : 1.0,
        complianceRate: covered > 0 ? round6(satisfied / covered) : 1.0,
        passed: violated === 0,
        violations,
    };
}

// ============================================================================
// TransitionSystemIdentifier (Unified Identification Engine)
// ============================================================================

export class TransitionSystemIdentifier {
    constructor(options = {}) {
        this.physicalTolerance = Math.max(1e-6, Number(options.physicalTolerance ?? 0.1));
        this.disagreementProbThreshold = clamp(Number(options.disagreementProbThreshold ?? 0.5), 0.01, 0.99);
    }

    /**
     * Quantify per-transition / per-region epistemic uncertainty and total model entropy
     * over either a DigitalAppTransitionModel, PhysicalTransitionAdapter, or CoupledPhysicalDigitalBridge.
     */
    quantifyUncertainty(system, { probeStates = null, candidateActions = null } = {}) {
        assertTransitionSystemInterface(system);

        const evaluated = new Map();
        const evaluatePair = (state, action) => {
            const pred = system.predict(state, action);
            const key = `${pred.stateKey}==> ${pred.actionKey}`;
            if (!evaluated.has(key)) {
                evaluated.set(key, {
                    stateKey: pred.stateKey,
                    actionKey: pred.actionKey,
                    state: deepClone(state),
                    action: deepClone(action),
                    epistemicUncertainty: pred.epistemicUncertainty,
                    entropy: pred.entropy,
                    observations: pred.observations,
                    known: pred.known,
                });
            }
        };

        // 1. Evaluate all previously observed pairs
        if (typeof system.listKnownPairs === 'function') {
            for (const pair of system.listKnownPairs()) {
                evaluatePair(pair.state, pair.action);
            }
        }

        // 2. For Digital models, include unexplored declared/known (state, action) edges
        if (system.domain === TRANSITION_DOMAINS.DIGITAL && typeof system.getUnexploredEdges === 'function') {
            for (const edge of system.getUnexploredEdges(candidateActions)) {
                evaluatePair(edge.state, edge.action);
            }
        }

        // 3. Evaluate explicit probeStates x candidateActions if provided
        const statesList = Array.isArray(probeStates)
            ? probeStates
            : (system.knownStates ? [...system.knownStates.values()] : (system.states ? [...system.states.values()] : []));
        const actionsList = Array.isArray(candidateActions)
            ? candidateActions
            : (system.knownActions ? [...system.knownActions.values()] : (system.actions ? [...system.actions.values()] : []));

        if (Array.isArray(probeStates) || Array.isArray(candidateActions)) {
            for (const s of statesList) {
                for (const a of actionsList) {
                    evaluatePair(s, a);
                }
            }
        }

        const regionMap = [...evaluated.values()].sort(
            (a, b) => b.epistemicUncertainty - a.epistemicUncertainty || b.entropy - a.entropy
        );

        let totalModelEntropy = 0;
        let sumEpistemic = 0;
        let maxEpistemic = 0;
        let knownEdgeCount = 0;
        let unexploredEdgeCount = 0;

        for (const r of regionMap) {
            totalModelEntropy += r.entropy;
            sumEpistemic += r.epistemicUncertainty;
            if (r.epistemicUncertainty > maxEpistemic) maxEpistemic = r.epistemicUncertainty;
            if (r.known) knownEdgeCount += 1;
            else unexploredEdgeCount += 1;
        }

        const totalEdges = regionMap.length;
        return {
            domain: system.domain,
            totalModelEntropy: round6(totalModelEntropy),
            meanEpistemicUncertainty: totalEdges > 0 ? round6(sumEpistemic / totalEdges) : 0,
            maxEpistemicUncertainty: round6(maxEpistemic),
            knownEdgeCount,
            unexploredEdgeCount,
            coverageRatio: totalEdges > 0 ? round6(knownEdgeCount / totalEdges) : 1.0,
            regionMap,
        };
    }

    /**
     * Propose active information-gain / counterexample-seeking queries within budget.
     * Supports unexplored edges, high-disagreement predictions, and explicit boundary-condition probes.
     */
    proposeActiveQueries(
        system,
        candidateActions = [],
        {
            budget = 5,
            costFn = null,
            probeStates = null,
            boundaryProbes = [],
        } = {}
    ) {
        assertTransitionSystemInterface(system);

        const candidates = [];
        const seen = new Set();

        const addCandidate = (state, action, source = 'state_action_grid') => {
            const pred = system.predict(state, action);
            const pairKey = `${pred.stateKey}==> ${pred.actionKey}`;
            if (seen.has(pairKey)) return;
            seen.add(pairKey);

            const cost = Math.max(1e-6, Number(costFn ? costFn({ state, action, prediction: pred, source }) : 1.0));

            // Expected information gain proxy:
            // High for unexplored transitions, high ensemble disagreement, high predictive entropy,
            // and boosted slightly for boundary-condition probes.
            const boundaryBonus = source === 'boundary_probe' ? 0.15 : 0;
            const noveltyBonus = pred.known ? 0 : 0.35;
            const eig = round6(
                pred.epistemicUncertainty * (1 + pred.entropy) + noveltyBonus + boundaryBonus
            );
            const scorePerCost = round6(eig / cost);

            let rationale = 'high_epistemic_uncertainty';
            if (!pred.known) rationale = 'unexplored_transition';
            else if (source === 'boundary_probe') rationale = 'boundary_condition_probe';
            else if (system.domain === TRANSITION_DOMAINS.PHYSICAL && pred.continuousPrediction?.rmsSpread > 0) {
                rationale = 'high_ensemble_disagreement';
            } else if (pred.entropy > 0.1) {
                rationale = 'high_transition_entropy';
            }

            candidates.push({
                state: deepClone(state),
                action: deepClone(action),
                stateKey: pred.stateKey,
                actionKey: pred.actionKey,
                known: pred.known,
                observations: pred.observations,
                epistemicUncertainty: pred.epistemicUncertainty,
                entropy: pred.entropy,
                expectedInformationGain: eig,
                cost: round6(cost),
                scorePerCost,
                source,
                rationale,
            });
        };

        // Explicit boundary probes first
        for (const bp of boundaryProbes ?? []) {
            if (bp && bp.state !== undefined && bp.action !== undefined) {
                addCandidate(bp.state, bp.action, 'boundary_probe');
            }
        }

        // Gather states
        const states = Array.isArray(probeStates) && probeStates.length > 0
            ? probeStates
            : (system.states
                ? [...system.states.values()]
                : (system.knownStates ? [...system.knownStates.values()] : []));

        // Gather actions (supports either action list or { state, action } entries)
        for (const item of candidateActions ?? []) {
            if (item && typeof item === 'object' && item.state !== undefined && item.action !== undefined) {
                addCandidate(item.state, item.action, 'explicit_candidate');
            } else {
                for (const s of states) {
                    addCandidate(s, item, 'state_action_grid');
                }
            }
        }

        // Also include known model edges if no candidateActions given
        if ((!candidateActions || candidateActions.length === 0) && typeof system.listKnownPairs === 'function') {
            for (const pair of system.listKnownPairs()) {
                addCandidate(pair.state, pair.action, 'known_pair');
            }
        }

        candidates.sort((a, b) => b.scorePerCost - a.scorePerCost || b.expectedInformationGain - a.expectedInformationGain);

        const proposals = [];
        let spent = 0;
        for (const c of candidates) {
            if (spent + c.cost <= budget + 1e-9) {
                proposals.push({ rank: proposals.length + 1, ...c });
                spent += c.cost;
            }
        }

        return {
            domain: system.domain,
            budget,
            totalCost: round6(spent),
            candidateCount: candidates.length,
            proposals,
        };
    }

    /**
     * L*-style counterexample discovery: actively searches candidate action sequences for
     * minimal prefixes where hypothesisModel disagrees with empirical oracle execution,
     * and optionally refines hypothesisModel from each discovered counterexample.
     *
     * Supports:
     *   - Interactive oracle: `{ reset(initialState?), step(action) }` or `{ transition(state, action) }`
     *   - Recorded traces: `Array<Array<Transition>>` or `Array<{ transitions }>`
     */
    discoverCounterexamples(
        hypothesisModel,
        oracleTraceOrEnv,
        candidateSequences = [],
        {
            refine = true,
            minimize = true,
            maxCounterexamples = Infinity,
            resetState = null,
            physicalTolerance = this.physicalTolerance,
            recordRefinementFingerprints = true,
        } = {}
    ) {
        assertTransitionSystemInterface(hypothesisModel);

        const isInteractiveStep = oracleTraceOrEnv && typeof oracleTraceOrEnv.step === 'function';
        const isTransitionFn = oracleTraceOrEnv && typeof oracleTraceOrEnv.transition === 'function';
        const isRecordedTraces = Array.isArray(oracleTraceOrEnv);

        if (!isInteractiveStep && !isTransitionFn && !isRecordedTraces) {
            throw new TypeError('discoverCounterexamples requires an interactive oracle ({ reset?, step } or { transition }) or an array of empirical traces');
        }

        const counterexamples = [];
        let refinedCount = 0;
        let totalSequencesTested = 0;

        const checkDisagreement = (fromState, action, observedToState) => {
            const pred = hypothesisModel.predict(fromState, action);
            if (!pred.known) {
                return {
                    disagrees: true,
                    reason: 'unobserved_transition',
                    predicted: null,
                    severity: 1.0,
                };
            }
            if (hypothesisModel.domain === TRANSITION_DOMAINS.PHYSICAL) {
                const predMean = pred.continuousPrediction.meanState;
                const obsVec = extractPhysicalVector(observedToState, hypothesisModel.stateNames, 'observedToState');
                let sq = 0;
                for (let d = 0; d < obsVec.length; d++) {
                    const diff = obsVec[d] - predMean[d];
                    sq += diff * diff;
                }
                const err = Math.sqrt(sq / Math.max(1, obsVec.length));
                if (err > physicalTolerance) {
                    return {
                        disagrees: true,
                        reason: 'continuous_prediction_exceeds_tolerance',
                        predicted: predMean,
                        errorNorm: round6(err),
                        severity: clamp(err / physicalTolerance, 0, 10),
                    };
                }
                return { disagrees: false };
            }

            const obsKey = hypothesisModel.stateKey(observedToState);
            const top = pred.mostLikely;
            const obsDist = pred.distribution.find(d => d.toStateKey === obsKey);
            if (!top || top.toStateKey !== obsKey || (obsDist?.probability ?? 0) < this.disagreementProbThreshold) {
                return {
                    disagrees: true,
                    reason: top?.toStateKey !== obsKey ? 'predicted_state_mismatch' : 'low_predicted_probability',
                    predicted: top?.toState ?? null,
                    predictedProb: obsDist?.probability ?? 0,
                    severity: round6(1 - (obsDist?.probability ?? 0)),
                };
            }
            return { disagrees: false };
        };

        const runAndCheckTrace = (transitions, initialSequenceActions = null) => {
            totalSequencesTested += 1;
            for (let idx = 0; idx < transitions.length; idx++) {
                const tr = transitions[idx];
                const check = checkDisagreement(tr.fromState, tr.action, tr.toState);
                if (check.disagrees) {
                    const prefixTransitions = minimize ? transitions.slice(0, idx + 1) : transitions;
                    const minimalSequence = initialSequenceActions
                        ? initialSequenceActions.slice(0, idx + 1)
                        : prefixTransitions.map(t => deepClone(t.action));

                    const ce = {
                        divergenceStep: idx,
                        minimalSequence,
                        fromState: deepClone(tr.fromState),
                        action: deepClone(tr.action),
                        predicted: deepClone(check.predicted),
                        observed: deepClone(tr.toState),
                        observables: tr.observables !== undefined ? deepClone(tr.observables) : null,
                        reason: check.reason,
                        severity: check.severity,
                    };
                    counterexamples.push(ce);

                    if (refine) {
                        for (const pTr of prefixTransitions) {
                            hypothesisModel.observeTransition({
                                fromState: pTr.fromState,
                                action: pTr.action,
                                toState: pTr.toState,
                                observables: pTr.observables ?? null,
                                latencyMs: pTr.latencyMs ?? null,
                                timestamp: pTr.timestamp ?? null,
                                recordFingerprint: recordRefinementFingerprints,
                            });
                        }
                        refinedCount += 1;
                    }
                    break;
                }
            }
        };

        if (isRecordedTraces) {
            const traces = oracleTraceOrEnv.map(t => (Array.isArray(t) ? t : (t?.transitions ?? [])));
            if (candidateSequences.length > 0) {
                // Filter/match recorded traces against candidate action sequence prefixes
                for (const seqSpec of candidateSequences) {
                    if (counterexamples.length >= maxCounterexamples) break;
                    const actions = Array.isArray(seqSpec) ? seqSpec : (seqSpec?.actions ?? []);
                    const actKeys = actions.map(a => hypothesisModel.actionKey(a));
                    for (const trace of traces) {
                        if (trace.length < actions.length) continue;
                        const matchesPrefix = actKeys.every((ak, i) => hypothesisModel.actionKey(trace[i].action) === ak);
                        if (matchesPrefix) {
                            runAndCheckTrace(trace.slice(0, actions.length), actions);
                            break;
                        }
                    }
                }
            } else {
                for (const trace of traces) {
                    if (counterexamples.length >= maxCounterexamples) break;
                    runAndCheckTrace(trace);
                }
            }
        } else {
            // Interactive oracle execution
            for (const seqSpec of candidateSequences) {
                if (counterexamples.length >= maxCounterexamples) break;
                const actions = Array.isArray(seqSpec) ? seqSpec : (seqSpec?.actions ?? []);
                const initState = (!Array.isArray(seqSpec) && seqSpec?.initialState !== undefined)
                    ? seqSpec.initialState
                    : resetState;

                let curState = isInteractiveStep && typeof oracleTraceOrEnv.reset === 'function'
                    ? oracleTraceOrEnv.reset(initState)
                    : deepClone(initState);

                const executed = [];
                for (const act of actions) {
                    let stepOut;
                    if (isInteractiveStep) {
                        stepOut = oracleTraceOrEnv.step(act);
                    } else {
                        stepOut = oracleTraceOrEnv.transition(curState, act);
                    }
                    const nextState = (stepOut && typeof stepOut === 'object' && stepOut.state !== undefined)
                        ? stepOut.state
                        : (stepOut && typeof stepOut === 'object' && stepOut.toState !== undefined ? stepOut.toState : stepOut);
                    const observables = (stepOut && typeof stepOut === 'object' && stepOut.observables !== undefined)
                        ? stepOut.observables
                        : null;
                    const latencyMs = (stepOut && typeof stepOut === 'object' && stepOut.latencyMs !== undefined)
                        ? stepOut.latencyMs
                        : null;

                    executed.push({
                        fromState: deepClone(curState),
                        action: deepClone(act),
                        toState: deepClone(nextState),
                        observables,
                        latencyMs,
                    });
                    curState = nextState;
                }
                runAndCheckTrace(executed, actions);
            }
        }

        return {
            domain: hypothesisModel.domain,
            found: counterexamples.length > 0,
            counterexamples,
            refinedCount,
            totalSequencesTested,
        };
    }

    /**
     * Synthesize an executable, versioned behavioral contract from a learned transition system.
     */
    synthesizeBehavioralContract(
        system,
        {
            minObservations = 1,
            maxEntropy = 0.25,
            contractId = null,
            version = '1.0.0',
            physicalTolerance = this.physicalTolerance,
            metadata = {},
        } = {}
    ) {
        assertTransitionSystemInterface(system);

        const knownPairs = typeof system.listKnownPairs === 'function' ? system.listKnownPairs() : [];
        const modelSnapshot = typeof system.save === 'function' ? system.save() : { domain: system.domain };
        const modelDigest = sha256Hex(canonicalJson(modelSnapshot));
        const fps = typeof system.getTrainingFingerprints === 'function'
            ? system.getTrainingFingerprints()
            : { traces: [], transitions: [] };
        const allFps = [...new Set([...(fps.traces ?? []), ...(fps.transitions ?? [])])].sort();

        const rules = [];
        for (let i = 0; i < knownPairs.length; i++) {
            const pair = knownPairs[i];
            const pred = system.predict(pair.state, pair.action);
            if (!pred.known || pred.observations < minObservations) continue;
            if (pred.entropy > maxEntropy) continue;

            const ruleId = `rule-${String(rules.length + 1).padStart(3, '0')}`;
            let expectedPostconditions;
            let confidence;

            if (system.domain === TRANSITION_DOMAINS.PHYSICAL) {
                const cp = pred.continuousPrediction;
                expectedPostconditions = {
                    meanState: cp.meanState,
                    stdState: cp.stdState,
                    tolerancePerDim: cp.stdState.map(s => round6(Math.max(physicalTolerance, 3 * s))),
                    siUnits: cp.siUnits,
                    stateNames: cp.stateNames,
                    dt: cp.dt,
                };
                confidence = round6(clamp(1 - pred.epistemicUncertainty, 0, 1));
            } else {
                const top = pred.mostLikely;
                expectedPostconditions = {
                    toStateKey: top?.toStateKey ?? null,
                    toState: deepClone(top?.toState ?? null),
                    acceptableStates: pred.distribution
                        .filter(d => d.probability >= 0.1)
                        .map(d => deepClone(d.toState)),
                    probability: top?.probability ?? 0,
                    meanLatencyMs: top?.meanLatencyMs ?? null,
                };
                confidence = round6(clamp((top?.probability ?? 0) * (1 - 0.5 * pred.epistemicUncertainty), 0, 1));
            }

            rules.push({
                id: ruleId,
                preconditions: {
                    stateKey: pred.stateKey,
                    state: deepClone(pair.state),
                },
                actionKey: pred.actionKey,
                action: deepClone(pair.action),
                expectedPostconditions,
                confidence,
                entropy: pred.entropy,
                epistemicUncertainty: pred.epistemicUncertainty,
                evidenceCount: pred.observations,
                provenance: {
                    sourceModel: system.name ?? system.domain,
                    modelDigest,
                    synthesizedFromObservations: pred.observations,
                },
            });
        }

        const contractData = {
            schemaVersion: 'commandagi.behavioral-contract.v1',
            contractId: contractId ?? `contract-${system.name ?? system.domain}-${modelDigest.slice(0, 8)}`,
            version,
            domain: system.domain,
            representation: system.representation ?? system.domain,
            synthesizedAt: new Date().toISOString(),
            metadata: {
                ...deepClone(metadata),
                ...(system.domain === TRANSITION_DOMAINS.PHYSICAL
                    ? {
                        stateNames: [...system.stateNames],
                        stateUnits: [...system.stateUnits],
                        actionNames: [...system.actionNames],
                        actionUnits: [...system.actionUnits],
                        stateBinResolution: system.stateBinResolution,
                        actionBinResolution: system.actionBinResolution,
                        physicalTolerance,
                    }
                    : {}),
            },
            provenance: {
                modelName: system.name ?? null,
                modelDigest,
                minObservations,
                maxEntropy,
                trainingFingerprintCount: allFps.length,
                trainingFingerprintsDigest: sha256Hex(canonicalJson(allFps)),
                trainingFingerprints: allFps,
            },
            rules,
        };
        contractData.contractDigest = sha256Hex(canonicalJson(contractData));

        // Attach executable verification helpers non-enumerably so JSON.stringify emits pure contract JSON
        Object.defineProperties(contractData, {
            evaluateTransition: {
                enumerable: false,
                value(transition, opts = {}) {
                    return verifyBehavioralContract(contractData, [transition], opts);
                },
            },
            verifyTrace: {
                enumerable: false,
                value(trace, opts = {}) {
                    return verifyBehavioralContract(contractData, trace, opts);
                },
            },
            toJSON: {
                enumerable: false,
                value() {
                    const plain = {};
                    for (const k of Object.keys(contractData)) plain[k] = contractData[k];
                    return plain;
                },
            },
        });

        return contractData;
    }

    /**
     * Validate a behavioral contract or transition model against strictly held-out traces.
     * Refuses self-referential reuse of training traces via SHA-256 fingerprint checks!
     */
    validateIndependently(
        contractOrModel,
        heldOutTraces,
        trainingFingerprints = null,
        {
            physicalTolerance = this.physicalTolerance,
            calibrationBins = 5,
            checkTransitionLevelLeakage = false,
        } = {}
    ) {
        if (!Array.isArray(heldOutTraces) || heldOutTraces.length === 0) {
            throw new TypeError('validateIndependently requires a non-empty array of held-out traces');
        }

        const isContract = Boolean(contractOrModel?.schemaVersion === 'commandagi.behavioral-contract.v1');
        if (!isContract) {
            assertTransitionSystemInterface(contractOrModel);
        }

        // Assemble training fingerprint set from explicit arg or embedded provenance
        const trainSet = new Set();
        const addFps = src => {
            if (!src) return;
            if (src instanceof Set || Array.isArray(src)) {
                for (const fp of src) if (typeof fp === 'string') trainSet.add(fp);
            } else if (typeof src === 'object') {
                for (const fp of src.traces ?? []) trainSet.add(fp);
                if (checkTransitionLevelLeakage) {
                    for (const fp of src.transitions ?? []) trainSet.add(fp);
                }
            }
        };

        if (trainingFingerprints !== null && trainingFingerprints !== undefined) {
            addFps(trainingFingerprints);
        } else if (isContract) {
            addFps(contractOrModel.provenance?.trainingFingerprints);
        } else if (typeof contractOrModel.getTrainingFingerprints === 'function') {
            addFps(contractOrModel.getTrainingFingerprints());
        }

        // Normalize traces & strictly verify zero SHA-256 overlap with training traces
        const overlappingFingerprints = [];
        const heldOutFingerprints = [];
        const normalizedTraces = [];

        for (let ti = 0; ti < heldOutTraces.length; ti++) {
            const rawTrace = heldOutTraces[ti];
            const transitions = Array.isArray(rawTrace) ? rawTrace : (rawTrace?.transitions ?? []);
            const normTransitions = transitions.map(tr => {
                if (contractOrModel.domain === TRANSITION_DOMAINS.DIGITAL) {
                    return {
                        fromState: normalizeDigitalState(tr.fromState),
                        action: normalizeDigitalAction(tr.action),
                        toState: normalizeDigitalState(tr.toState),
                        ...(tr.observables !== undefined && tr.observables !== null ? { observables: tr.observables } : {}),
                    };
                }
                if (contractOrModel.domain === TRANSITION_DOMAINS.PHYSICAL) {
                    const sNames = isContract ? contractOrModel.metadata?.stateNames : contractOrModel.stateNames;
                    const aNames = isContract ? contractOrModel.metadata?.actionNames : contractOrModel.actionNames;
                    return {
                        fromState: extractPhysicalVector(tr.fromState, sNames, 'fromState'),
                        action: extractPhysicalVector(tr.action, aNames, 'action'),
                        toState: extractPhysicalVector(tr.toState, sNames, 'toState'),
                        ...(tr.observables !== undefined && tr.observables !== null ? { observables: tr.observables } : {}),
                    };
                }
                return deepClone(tr);
            });

            const traceFp = fingerprintTrace(normTransitions);
            heldOutFingerprints.push(traceFp);
            if (trainSet.has(traceFp)) {
                overlappingFingerprints.push({ traceIndex: ti, kind: 'trace', fingerprint: traceFp });
            }
            if (checkTransitionLevelLeakage) {
                for (let si = 0; si < normTransitions.length; si++) {
                    const trFp = fingerprintTransition(normTransitions[si]);
                    if (trainSet.has(trFp)) {
                        overlappingFingerprints.push({ traceIndex: ti, stepIndex: si, kind: 'transition', fingerprint: trFp });
                    }
                }
            }
            normalizedTraces.push(normTransitions);
        }

        if (overlappingFingerprints.length > 0) {
            const err = new Error(
                `Refused self-referential validation: ${overlappingFingerprints.length} held-out trace(s) match training SHA-256 fingerprints`
            );
            err.code = 'DATA_LEAKAGE_TRAINING_TRACE_REUSE';
            err.overlappingFingerprints = overlappingFingerprints;
            throw err;
        }

        // Evaluate all held-out transitions
        let totalTransitions = 0;
        let coveredTransitions = 0;
        let correctTransitions = 0;
        let brierSum = 0;
        let physSqErrSum = 0;
        let physDimCount = 0;
        const calibrationSamples = [];
        const counterexamples = [];

        for (let ti = 0; ti < normalizedTraces.length; ti++) {
            const trace = normalizedTraces[ti];
            for (let si = 0; si < trace.length; si++) {
                const tr = trace[si];
                totalTransitions += 1;

                let isCovered = false;
                let isCorrect = false;
                let confidence = 0;
                let predictedVal = null;

                if (isContract) {
                    const rule = (contractOrModel.rules ?? []).find(
                        r => ruleMatchesPrecondition(contractOrModel, r, tr.fromState, tr.action)
                    );
                    if (rule) {
                        isCovered = true;
                        confidence = clamp(rule.confidence, 0, 1);
                        const post = rule.expectedPostconditions;
                        if (contractOrModel.domain === TRANSITION_DOMAINS.PHYSICAL && post.meanState) {
                            predictedVal = post.meanState;
                            const tol = Math.max(physicalTolerance, ...(post.tolerancePerDim ?? [0]));
                            isCorrect = statesMatch(TRANSITION_DOMAINS.PHYSICAL, post.meanState, tr.toState, tol);
                            for (let d = 0; d < tr.toState.length; d++) {
                                const diff = tr.toState[d] - post.meanState[d];
                                physSqErrSum += diff * diff;
                                physDimCount += 1;
                            }
                        } else {
                            predictedVal = post.toState;
                            const allowed = Array.isArray(post.acceptableStates) && post.acceptableStates.length > 0
                                ? post.acceptableStates
                                : [post.toState];
                            isCorrect = allowed.some(st => statesMatch(contractOrModel.domain, st, tr.toState, physicalTolerance));
                        }
                    }
                } else {
                    const pred = contractOrModel.predict(tr.fromState, tr.action);
                    isCovered = pred.known || contractOrModel.domain === TRANSITION_DOMAINS.PHYSICAL;
                    if (contractOrModel.domain === TRANSITION_DOMAINS.PHYSICAL) {
                        const mean = pred.continuousPrediction.meanState;
                        predictedVal = mean;
                        isCorrect = statesMatch(TRANSITION_DOMAINS.PHYSICAL, mean, tr.toState, physicalTolerance);
                        confidence = clamp(1 - pred.epistemicUncertainty, 0, 1);
                        for (let d = 0; d < tr.toState.length; d++) {
                            const diff = tr.toState[d] - mean[d];
                            physSqErrSum += diff * diff;
                            physDimCount += 1;
                        }
                    } else if (pred.known) {
                        const obsKey = contractOrModel.stateKey(tr.toState);
                        const top = pred.mostLikely;
                        predictedVal = top?.toState ?? null;
                        isCorrect = Boolean(top && top.toStateKey === obsKey);
                        confidence = clamp(top?.probability ?? 0, 0, 1);
                    }
                }

                if (isCovered) coveredTransitions += 1;
                if (isCorrect) correctTransitions += 1;

                const outcomeIndicator = isCorrect ? 1 : 0;
                brierSum += (confidence - outcomeIndicator) ** 2;
                calibrationSamples.push({ confidence, correct: outcomeIndicator });

                if (!isCorrect) {
                    counterexamples.push({
                        traceIndex: ti,
                        stepIndex: si,
                        fromState: deepClone(tr.fromState),
                        action: deepClone(tr.action),
                        predicted: deepClone(predictedVal),
                        observed: deepClone(tr.toState),
                        covered: isCovered,
                        confidence: round6(confidence),
                    });
                }
            }
        }

        // Expected Calibration Error (ECE)
        const numBins = Math.max(2, Math.round(calibrationBins));
        const bins = Array.from({ length: numBins }, () => ({ count: 0, confSum: 0, accSum: 0 }));
        for (const s of calibrationSamples) {
            const idx = Math.min(numBins - 1, Math.floor(clamp(s.confidence, 0, 0.999999) * numBins));
            bins[idx].count += 1;
            bins[idx].confSum += s.confidence;
            bins[idx].accSum += s.correct;
        }
        let ece = 0;
        for (const b of bins) {
            if (b.count > 0) {
                ece += (b.count / Math.max(1, totalTransitions)) * Math.abs(b.accSum / b.count - b.confSum / b.count);
            }
        }

        const accuracy = totalTransitions > 0 ? round6(correctTransitions / totalTransitions) : 1.0;
        const coverage = totalTransitions > 0 ? round6(coveredTransitions / totalTransitions) : 1.0;
        const calibrationError = round6(ece);
        const brierScore = totalTransitions > 0 ? round6(brierSum / totalTransitions) : 0;
        const physicalRmse = physDimCount > 0 ? round6(Math.sqrt(physSqErrSum / physDimCount)) : null;

        const report = {
            domain: contractOrModel.domain,
            targetKind: isContract ? 'behavioral_contract' : 'transition_model',
            heldOutTraceCount: heldOutTraces.length,
            totalTransitions,
            coveredTransitions,
            correctTransitions,
            accuracy,
            coverage,
            calibrationError,
            brierScore,
            ...(physicalRmse !== null ? { physicalRmse } : {}),
            counterexamples,
            leakageChecked: true,
            heldOutFingerprints,
            passed: counterexamples.length === 0 && coverage > 0,
        };
        report.validationFingerprint = sha256Hex(canonicalJson({
            heldOutFingerprints,
            accuracy,
            coverage,
            calibrationError,
            counterexampleCount: counterexamples.length,
        }));
        return report;
    }
}
