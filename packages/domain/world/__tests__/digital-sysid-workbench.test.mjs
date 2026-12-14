import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import {
    TRANSITION_DOMAINS,
    sha256Hex,
    canonicalJson,
    fingerprintTrace,
    DigitalAppTransitionModel,
    PhysicalTransitionAdapter,
    CoupledPhysicalDigitalBridge,
    TransitionSystemIdentifier,
    verifyBehavioralContract,
} from '../digital-sysid.js';

import {
    InverseWorkbenchSession,
    DEFAULT_FIDELITY_PROFILES,
} from '../../../runtime/adapters/inverse-workbench.js';

// ============================================================================
// Helper: Continuous Spring-Mass-Damper RK4 Integrator (SI units: m, m/s, N, kg, N/m, N·s/m)
// ============================================================================

function stepSpringMassDamper(stateVec, actionVec, params, dt) {
    const [x, v] = stateVec;
    const F = actionVec[0] ?? 0;
    const m = params.m ?? 1.0;
    const k = params.k ?? 10.0;
    const c = params.c ?? 1.0;

    const deriv = (px, pv) => [pv, (F - c * pv - k * px) / m];
    const [k1x, k1v] = deriv(x, v);
    const [k2x, k2v] = deriv(x + 0.5 * dt * k1x, v + 0.5 * dt * k1v);
    const [k3x, k3v] = deriv(x + 0.5 * dt * k2x, v + 0.5 * dt * k2v);
    const [k4x, k4v] = deriv(x + dt * k3x, v + dt * k3v);

    return [
        x + (dt / 6) * (k1x + 2 * k2x + 2 * k3x + k4x),
        v + (dt / 6) * (k1v + 2 * k2v + 2 * k3v + k4v),
    ];
}

function simulateSmdRollout({ k, c, m = 1.0, x0 = 0.8, v0 = 0.0, forceFn = t => 2.5 * Math.sin(3.0 * t), dt = 0.02, steps = 40, substeps = 1 }) {
    const frames = [];
    let state = [x0, v0];
    const subDt = dt / Math.max(1, substeps);
    for (let i = 0; i < steps; i++) {
        const t = i * dt;
        frames.push({
            t: Math.round(t * 1e6) / 1e6,
            position: [state[0]],
            velocity: [state[1]],
        });
        const F = forceFn(t);
        for (let s = 0; s < substeps; s++) {
            state = stepSpringMassDamper(state, [F], { m, k, c }, subDt);
        }
    }
    return frames;
}

// ============================================================================
// Helper: ComputaCo-like Multi-Screen Desktop Workflow Oracle
// (terminal -> editor -> test_runner -> pr_submit, with hidden lint modal error!)
// ============================================================================

function createComputaCoDesktopOracle() {
    const STATES = {
        terminal: {
            screen: 'terminal',
            route: '/workspace/terminal',
            focusedWidget: 'shell_prompt',
            domStateHash: 'dom_term_01',
            appFlags: { dirty: false, lintErrors: false, testsPassed: false },
        },
        editorClean: {
            screen: 'editor',
            route: '/workspace/editor/app.js',
            focusedWidget: 'code_buffer',
            domStateHash: 'dom_edit_clean',
            appFlags: { dirty: false, lintErrors: false, testsPassed: false },
        },
        editorDirtyValid: {
            screen: 'editor',
            route: '/workspace/editor/app.js',
            focusedWidget: 'code_buffer',
            domStateHash: 'dom_edit_dirty_ok',
            appFlags: { dirty: true, lintErrors: false, testsPassed: false },
        },
        editorDirtyLintError: {
            screen: 'editor',
            route: '/workspace/editor/app.js',
            focusedWidget: 'code_buffer',
            domStateHash: 'dom_edit_dirty_lint',
            appFlags: { dirty: true, lintErrors: true, testsPassed: false },
        },
        modalLintError: {
            screen: 'modal_lint_error',
            route: '/workspace/editor/app.js#lint-modal',
            focusedWidget: 'modal_dismiss_btn',
            domStateHash: 'dom_modal_lint_err',
            appFlags: { dirty: true, lintErrors: true, testsPassed: false, modalOpen: true },
        },
        testRunnerPass: {
            screen: 'test_runner',
            route: '/workspace/tests',
            focusedWidget: 'open_pr_btn',
            domStateHash: 'dom_tests_pass',
            appFlags: { dirty: false, lintErrors: false, testsPassed: true },
        },
        prSubmitForm: {
            screen: 'pr_submit',
            route: '/workspace/git/pr/new',
            focusedWidget: 'submit_pr_btn',
            domStateHash: 'dom_pr_form',
            appFlags: { dirty: false, lintErrors: false, testsPassed: true },
        },
        prSubmitted: {
            screen: 'pr_submitted',
            route: '/workspace/git/pr/42',
            focusedWidget: 'pr_status_badge',
            domStateHash: 'dom_pr_done',
            appFlags: { dirty: false, lintErrors: false, testsPassed: true, prMergedReady: true },
        },
    };

    let current = { ...STATES.terminal, appFlags: { ...STATES.terminal.appFlags } };

    function transition(state, action) {
        const sc = state.screen;
        const type = action.type;
        const target = action.target ?? action.key ?? action.endpoint ?? '';

        if (sc === 'terminal' && type === 'hotkey' && target === 'Ctrl+E') {
            return { state: STATES.editorClean, observables: { windowTitle: 'Editor - app.js' }, latencyMs: 32 };
        }
        if (sc === 'editor' && type === 'type' && target === 'code_buffer') {
            if (action.value && String(action.value).includes('SYNTAX_BUG')) {
                return { state: STATES.editorDirtyLintError, observables: { gutterWarnings: 1 }, latencyMs: 14 };
            }
            return { state: STATES.editorDirtyValid, observables: { gutterWarnings: 0 }, latencyMs: 12 };
        }
        if (sc === 'editor' && type === 'click' && target === 'run_tests_btn') {
            // Hidden modal/error counterexample when lintErrors === true!
            if (state.appFlags?.lintErrors) {
                return {
                    state: STATES.modalLintError,
                    observables: { errorBanner: 'Cannot run tests: unresolved lint errors' },
                    latencyMs: 18,
                };
            }
            return { state: STATES.testRunnerPass, observables: { testsPassed: 12, testsFailed: 0 }, latencyMs: 240 };
        }
        if (sc === 'modal_lint_error' && type === 'click' && target === 'modal_dismiss_btn') {
            return { state: STATES.editorDirtyLintError, observables: { modalClosed: true }, latencyMs: 10 };
        }
        if (sc === 'test_runner' && type === 'click' && target === 'open_pr_btn') {
            return { state: STATES.prSubmitForm, observables: { branch: 'feat/sysid' }, latencyMs: 45 };
        }
        if (sc === 'pr_submit' && type === 'submit' && target === 'create_pr_form') {
            return { state: STATES.prSubmitted, observables: { prNumber: 42 }, latencyMs: 185 };
        }
        if (sc === 'pr_submit' && type === 'api_call' && target === '/api/v1/pulls') {
            return { state: STATES.prSubmitted, observables: { status: 201, prNumber: 42 }, latencyMs: 140 };
        }
        return { state, observables: { noop: true }, latencyMs: 5 };
    }

    return {
        STATES,
        reset(initialState = null) {
            current = initialState ? structuredClone(initialState) : structuredClone(STATES.terminal);
            return structuredClone(current);
        },
        step(action) {
            const res = transition(current, action);
            current = structuredClone(res.state);
            return {
                state: structuredClone(current),
                observables: res.observables,
                latencyMs: res.latencyMs,
            };
        },
        transition,
    };
}

// ============================================================================
// Tests: SHA-256 & Strict Domain Representation Separation
// ============================================================================

test('pure-JS sha256Hex matches Node crypto.createHash("sha256") bit-for-bit', () => {
    const inputs = [
        '',
        'abc',
        'commandagi-inverse-simulation-workbench',
        'a'.repeat(55),
        'a'.repeat(56),
        'a'.repeat(64),
        'a'.repeat(200),
        'λ-physics-Ω-digital-🖥️',
        canonicalJson({ z: 1, a: [true, false, null, -0, 3.14159] }),
    ];
    for (const s of inputs) {
        const expected = crypto.createHash('sha256').update(s, 'utf8').digest('hex');
        assert.equal(sha256Hex(s), expected, `SHA-256 mismatch for input length ${s.length}`);
    }
});

test('strict representation separation: digital GUI models reject physical SI vectors and vice versa', () => {
    const digital = new DigitalAppTransitionModel({ name: 'desktop-app' });
    const physical = new PhysicalTransitionAdapter({
        name: 'smd-sim',
        stepFn: stepSpringMassDamper,
        dt: 0.02,
        stateNames: ['x', 'v'],
        stateUnits: ['m', 'm/s'],
        actionNames: ['F'],
        actionUnits: ['N'],
        ensemble: [{ id: 'h0', params: { m: 1, k: 10, c: 1 } }],
    });

    // Digital model rejects raw numeric vectors and physical SI state objects
    assert.throws(() => digital.stateKey([0.5, -0.1]), /rejects raw numeric state vectors/);
    assert.throws(() => digital.stateKey({ domain: TRANSITION_DOMAINS.PHYSICAL, vector: [0.5, 0], siUnits: ['m', 'm/s'] }), /physical SI/);

    // Physical adapter rejects GUI screen/DOM state objects
    assert.throws(
        () => physical.stateKey({ screen: 'terminal', route: '/term', domStateHash: 'abc' }),
        /rejects digital GUI/
    );
});

// ============================================================================
// Tests: Section 11 — DigitalAppTransitionModel & TransitionSystemIdentifier
// ============================================================================

test('Section 11 (Digital): ComputaCo multi-screen workflow learning, active queries, L* counterexample discovery, contract synthesis & leakage-proof held-out validation', () => {
    const oracle = createComputaCoDesktopOracle();
    const { STATES } = oracle;
    const model = new DigitalAppTransitionModel({ name: 'computaco-ide-workflow', priorAlpha: 0.5 });
    const identifier = new TransitionSystemIdentifier();

    const ACTIONS = {
        openEditor: { type: 'hotkey', key: 'Ctrl+E' },
        typeClean: { type: 'type', target: 'code_buffer', value: 'export const ok = true;' },
        typeBug: { type: 'type', target: 'code_buffer', value: 'SYNTAX_BUG;;;' },
        runTests: { type: 'click', target: 'run_tests_btn' },
        dismissModal: { type: 'click', target: 'modal_dismiss_btn' },
        openPr: { type: 'click', target: 'open_pr_btn' },
        submitPr: { type: 'submit', target: 'create_pr_form' },
        apiSubmitPr: { type: 'api_call', endpoint: '/api/v1/pulls' },
    };

    // Train model on happy-path workflow traces (repeated observations reduce epistemic uncertainty)
    const happyTrace = [
        { fromState: STATES.terminal, action: ACTIONS.openEditor, toState: STATES.editorClean, latencyMs: 30 },
        { fromState: STATES.editorClean, action: ACTIONS.typeClean, toState: STATES.editorDirtyValid, latencyMs: 12 },
        { fromState: STATES.editorDirtyValid, action: ACTIONS.runTests, toState: STATES.testRunnerPass, latencyMs: 235 },
        { fromState: STATES.testRunnerPass, action: ACTIONS.openPr, toState: STATES.prSubmitForm, latencyMs: 44 },
        { fromState: STATES.prSubmitForm, action: ACTIONS.submitPr, toState: STATES.prSubmitted, latencyMs: 180 },
    ];
    for (let i = 0; i < 4; i++) {
        model.observeTrace(happyTrace);
    }

    // Also observe typing buggy code once, and register a mistaken optimistic prior edge
    // pretending runTests from editorDirtyLintError still goes to testRunnerPass (which is WRONG!)
    model.observeTransition({
        fromState: STATES.editorClean,
        action: ACTIONS.typeBug,
        toState: STATES.editorDirtyLintError,
        latencyMs: 15,
    });
    model.observeTransition({
        fromState: STATES.editorDirtyLintError,
        action: ACTIONS.runTests,
        toState: STATES.testRunnerPass, // Deliberately erroneous hypothesis to test L* counterexample discovery!
        latencyMs: 200,
    });

    // Verify predictions on known vs unexplored edges
    const knownPred = model.predict(STATES.terminal, ACTIONS.openEditor);
    assert.equal(knownPred.known, true);
    assert.equal(knownPred.entropy, 0);
    assert.equal(knownPred.mostLikely.toState.screen, 'editor');
    assert.ok(knownPred.epistemicUncertainty < 0.35, `Expected low epistemic uncertainty after 4 obs, got ${knownPred.epistemicUncertainty}`);

    const unknownPred = model.predict(STATES.prSubmitForm, ACTIONS.apiSubmitPr);
    assert.equal(unknownPred.known, false);
    assert.equal(unknownPred.epistemicUncertainty, 1.0);
    assert.ok(unknownPred.entropy > 0);

    // Quantify uncertainty across known + unexplored edges
    const uq = identifier.quantifyUncertainty(model, {
        candidateActions: [ACTIONS.openEditor, ACTIONS.runTests, ACTIONS.apiSubmitPr],
    });
    assert.equal(uq.domain, TRANSITION_DOMAINS.DIGITAL);
    assert.ok(uq.unexploredEdgeCount > 0);
    assert.ok(uq.regionMap[0].epistemicUncertainty >= uq.regionMap.at(-1).epistemicUncertainty);

    // Propose active queries within budget respecting custom costFn
    const activePlan = identifier.proposeActiveQueries(
        model,
        [
            { state: STATES.terminal, action: ACTIONS.openEditor }, // already well-known
            { state: STATES.prSubmitForm, action: ACTIONS.apiSubmitPr }, // unexplored
            { state: STATES.editorDirtyLintError, action: ACTIONS.runTests }, // only 1 obs
        ],
        {
            budget: 3,
            costFn: ({ action }) => (action.type === 'api_call' ? 1.5 : 1.0),
        }
    );
    assert.ok(activePlan.proposals.length >= 2);
    assert.ok(activePlan.totalCost <= 3);
    // Unexplored API call or low-observation edge must outrank well-known openEditor
    assert.notEqual(activePlan.proposals[0].actionKey, model.actionKey(ACTIONS.openEditor));

    // L*-style counterexample discovery against interactive desktop oracle
    const ceResult = identifier.discoverCounterexamples(
        model,
        oracle,
        [
            [ACTIONS.openEditor, ACTIONS.typeClean, ACTIONS.runTests, ACTIONS.openPr, ACTIONS.submitPr],
            [ACTIONS.openEditor, ACTIONS.typeBug, ACTIONS.runTests, ACTIONS.dismissModal],
        ],
        { refine: true, minimize: true }
    );
    assert.equal(ceResult.found, true);
    assert.equal(ceResult.counterexamples.length, 1);
    const ce = ceResult.counterexamples[0];
    // Minimal prefix stops right at step index 2 (runTests on editorDirtyLintError -> modal_lint_error)
    assert.equal(ce.divergenceStep, 2);
    assert.equal(ce.minimalSequence.length, 3);
    assert.equal(ce.observed.screen, 'modal_lint_error');
    assert.equal(ce.predicted.screen, 'test_runner');
    assert.equal(ceResult.refinedCount, 1);

    // Observe the modal outcome 2 more times so refined model's mode flips cleanly to modal_lint_error
    model.observeTransition({ fromState: STATES.editorDirtyLintError, action: ACTIONS.runTests, toState: STATES.modalLintError, latencyMs: 18 });
    model.observeTransition({ fromState: STATES.editorDirtyLintError, action: ACTIONS.runTests, toState: STATES.modalLintError, latencyMs: 19 });
    model.observeTransition({ fromState: STATES.modalLintError, action: ACTIONS.dismissModal, toState: STATES.editorDirtyLintError, latencyMs: 10 });
    model.observeTransition({ fromState: STATES.prSubmitForm, action: ACTIONS.apiSubmitPr, toState: STATES.prSubmitted, latencyMs: 140 });

    const refinedPred = model.predict(STATES.editorDirtyLintError, ACTIONS.runTests);
    assert.equal(refinedPred.mostLikely.toState.screen, 'modal_lint_error');

    // Diff against reference transitions
    const refDiff = model.diffAgainstReference([
        { fromState: STATES.terminal, action: ACTIONS.openEditor, toState: STATES.editorClean },
        { fromState: STATES.editorDirtyLintError, action: ACTIONS.runTests, toState: STATES.modalLintError },
        { fromState: STATES.prSubmitForm, action: ACTIONS.apiSubmitPr, toState: STATES.prSubmitted },
    ]);
    assert.equal(refDiff.accuracy, 1.0);
    assert.equal(refDiff.disagreements.length, 0);

    // Synthesize executable versioned behavioral contract
    const contract = identifier.synthesizeBehavioralContract(model, {
        minObservations: 1,
        maxEntropy: 0.25,
        contractId: 'computaco-ide-v1',
        version: '1.0.0',
    });
    assert.equal(contract.schemaVersion, 'commandagi.behavioral-contract.v1');
    assert.equal(contract.domain, TRANSITION_DOMAINS.DIGITAL);
    assert.ok(contract.rules.length >= 5);
    assert.ok(contract.contractDigest.length === 64);

    // Contract is both directly executable and JSON-serializable
    const serialized = JSON.parse(JSON.stringify(contract));
    const heldOutTraceA = [
        { fromState: STATES.terminal, action: ACTIONS.openEditor, toState: STATES.editorClean },
        { fromState: STATES.editorClean, action: ACTIONS.typeClean, toState: STATES.editorDirtyValid },
        { fromState: STATES.editorDirtyValid, action: ACTIONS.runTests, toState: STATES.testRunnerPass },
        { fromState: STATES.testRunnerPass, action: ACTIONS.openPr, toState: STATES.prSubmitForm },
        { fromState: STATES.prSubmitForm, action: ACTIONS.apiSubmitPr, toState: STATES.prSubmitted },
    ];
    const directCheck = contract.verifyTrace(heldOutTraceA);
    const jsonCheck = verifyBehavioralContract(serialized, heldOutTraceA);
    assert.equal(directCheck.passed, true);
    assert.equal(jsonCheck.passed, true);
    assert.equal(directCheck.complianceRate, 1.0);

    // Independent validation MUST refuse reuse of training traces via SHA-256 fingerprint check!
    assert.throws(
        () => identifier.validateIndependently(contract, [happyTrace]),
        err => err.code === 'DATA_LEAKAGE_TRAINING_TRACE_REUSE'
    );
    assert.throws(
        () => identifier.validateIndependently(model, [happyTrace], model.getTrainingFingerprints()),
        err => err.code === 'DATA_LEAKAGE_TRAINING_TRACE_REUSE'
    );

    // Genuine held-out traces pass leakage check and report accuracy, calibration error & counterexamples
    const heldOutTraceWithNovelBug = [
        { fromState: STATES.terminal, action: ACTIONS.openEditor, toState: STATES.editorClean },
        { fromState: STATES.editorClean, action: ACTIONS.typeBug, toState: STATES.editorDirtyLintError },
        { fromState: STATES.editorDirtyLintError, action: ACTIONS.runTests, toState: STATES.modalLintError },
        { fromState: STATES.modalLintError, action: ACTIONS.dismissModal, toState: STATES.editorDirtyLintError },
    ];
    const valReport = identifier.validateIndependently(model, [heldOutTraceA, heldOutTraceWithNovelBug]);
    assert.equal(valReport.leakageChecked, true);
    assert.equal(valReport.accuracy, 1.0);
    assert.equal(valReport.coverage, 1.0);
    assert.ok(valReport.calibrationError >= 0 && valReport.calibrationError <= 1);
    assert.equal(valReport.counterexamples.length, 0);
    assert.equal(valReport.passed, true);
});

// ============================================================================
// Tests: Section 11 — PhysicalTransitionAdapter & Coupled Bridge
// ============================================================================

test('Section 11 (Physical): PhysicalTransitionAdapter on spring-mass-damper ensemble through unified TransitionSystemIdentifier API', () => {
    const TRUE_PARAMS = { m: 1.0, k: 16.0, c: 1.2 };
    const dt = 0.05;

    const phys = new PhysicalTransitionAdapter({
        name: 'smd-ensemble',
        stepFn: stepSpringMassDamper,
        dt,
        stateNames: ['position', 'velocity'],
        stateUnits: ['m', 'm/s'],
        actionNames: ['force'],
        actionUnits: ['N'],
        parameterUnits: { m: 'kg', k: 'N/m', c: 'N*s/m' },
        stateBinResolution: 0.05,
        observationNoiseStd: 0.015,
        uncertaintyScale: 0.08,
        ensemble: [
            { id: 'soft', params: { m: 1.0, k: 8.0, c: 0.4 } },
            { id: 'mid-low', params: { m: 1.0, k: 12.0, c: 0.8 } },
            { id: 'true-like', params: { m: 1.0, k: 16.0, c: 1.2 } },
            { id: 'stiff', params: { m: 1.0, k: 24.0, c: 2.2 } },
        ],
    });

    const identifier = new TransitionSystemIdentifier({ physicalTolerance: 0.05 });

    // Prediction preserves continuous SI vectors & metadata
    const initialPred = phys.predict([0.5, 0.0], [4.0]);
    assert.equal(initialPred.domain, TRANSITION_DOMAINS.PHYSICAL);
    assert.equal(initialPred.representation, 'continuous_si_dynamics');
    assert.deepEqual(initialPred.continuousPrediction.siUnits, ['m', 'm/s']);
    assert.equal(initialPred.continuousPrediction.meanState.length, 2);
    assert.ok(initialPred.continuousPrediction.rmsSpread > 0);

    // Active query selection prefers high-disagreement displaced/forced states over resting equilibrium [0, 0] with F=0
    const queryPlan = identifier.proposeActiveQueries(
        phys,
        [
            { state: [0.0, 0.0], action: [0.0] },
            { state: [1.0, -0.5], action: [8.0] },
            { state: [0.1, 0.0], action: [0.2] },
        ],
        { budget: 2 }
    );
    assert.equal(queryPlan.domain, TRANSITION_DOMAINS.PHYSICAL);
    assert.deepEqual(queryPlan.proposals[0].state, [1.0, -0.5]);

    // Observe empirical trajectory generated from TRUE_PARAMS -> Bayesian reweighting collapses onto true-like hypothesis
    const priorPosterior = phys.getPosteriorSummary();
    let s = [1.0, 0.0];
    const trainTrace = [];
    for (let i = 0; i < 12; i++) {
        const a = [3.0 * Math.cos(0.4 * i)];
        const sNext = stepSpringMassDamper(s, a, TRUE_PARAMS, dt);
        trainTrace.push({ fromState: s, action: a, toState: sNext });
        s = sNext;
    }
    phys.observeTrace(trainTrace);

    const postPosterior = phys.getPosteriorSummary();
    assert.ok(Math.abs(postPosterior.mean.k - 16.0) < 0.2, `Expected posterior k ~ 16, got ${postPosterior.mean.k}`);
    assert.ok(Math.abs(postPosterior.mean.c - 1.2) < 0.2, `Expected posterior c ~ 1.2, got ${postPosterior.mean.c}`);
    assert.ok(postPosterior.std.k < priorPosterior.std.k);

    // Independent validation refuses training trace reuse, passes on held-out initial condition
    assert.throws(
        () => identifier.validateIndependently(phys, [trainTrace]),
        err => err.code === 'DATA_LEAKAGE_TRAINING_TRACE_REUSE'
    );

    let hs = [-0.7, 0.4];
    const heldOutTrace = [];
    for (let i = 0; i < 8; i++) {
        const a = [-2.0];
        const hsNext = stepSpringMassDamper(hs, a, TRUE_PARAMS, dt);
        heldOutTrace.push({ fromState: hs, action: a, toState: hsNext });
        hs = hsNext;
    }
    const physVal = identifier.validateIndependently(phys, [heldOutTrace]);
    assert.equal(physVal.passed, true);
    assert.equal(physVal.accuracy, 1.0);
    assert.ok(physVal.physicalRmse < 0.01);

    // Synthesize physical behavioral contract with SI units & tolerance envelopes
    const physContract = identifier.synthesizeBehavioralContract(phys, { minObservations: 1, maxEntropy: 5.0 });
    assert.equal(physContract.domain, TRANSITION_DOMAINS.PHYSICAL);
    assert.ok(physContract.rules.length > 0);
    assert.deepEqual(physContract.rules[0].expectedPostconditions.siUnits, ['m', 'm/s']);
});

test('Section 11 (Coupled): physical keyboard actuation -> digital OS bridge keeps domains distinct', () => {
    const keyPhys = new PhysicalTransitionAdapter({
        name: 'key-switch',
        stepFn: ([z, vz], [forceN], { k, c, m }, dt) => stepSpringMassDamper([z, vz], [forceN], { k, c, m }, dt),
        dt: 0.01,
        stateNames: ['travel', 'velocity'],
        stateUnits: ['m', 'm/s'],
        actionNames: ['fingerForce'],
        actionUnits: ['N'],
        ensemble: [{ id: 'cherry-red', params: { m: 0.01, k: 22.5, c: 0.2 } }],
    });

    const osModel = new DigitalAppTransitionModel({ name: 'os-shell' });
    const idleScreen = { screen: 'desktop', route: '/', focusedWidget: 'launcher', domStateHash: 'd0', appFlags: {} };
    const termScreen = { screen: 'terminal', route: '/term', focusedWidget: 'prompt', domStateHash: 'd1', appFlags: {} };
    osModel.observeTransition({
        fromState: idleScreen,
        action: { type: 'hotkey', key: 'Ctrl+Alt+T' },
        toState: termScreen,
    });

    // Key travel >= 0.002 m (2 mm) triggers Ctrl+Alt+T hotkey on digital OS
    const bridge = new CoupledPhysicalDigitalBridge({
        physical: keyPhys,
        digital: osModel,
        bridgeFn: ({ toState }) => (toState[0] >= 0.002 ? { type: 'hotkey', key: 'Ctrl+Alt+T' } : null),
    });

    const softPress = bridge.predict({ physical: [0, 0], digital: idleScreen }, { physical: [0.01] });
    assert.equal(softPress.inducedDigitalAction, null);
    assert.equal(softPress.mostLikely.toState.digital.screen, 'desktop');

    const firmPress = bridge.predict({ physical: [0, 0], digital: idleScreen }, { physical: [1.2] });
    assert.deepEqual(firmPress.inducedDigitalAction, { type: 'hotkey', key: 'Ctrl+Alt+T' });
    assert.equal(firmPress.mostLikely.toState.digital.screen, 'terminal');
    assert.deepEqual(firmPress.mostLikely.toState.physical.siUnits, ['m', 'm/s']);
});

// ============================================================================
// Tests: Section 12 — InverseWorkbenchSession End-to-End Lifecycle
// ============================================================================

test('Section 12: InverseWorkbenchSession full lifecycle (import -> inspect -> select -> compare -> calibrate isolated -> active EIG -> unapproved gate -> approve -> fidelity compare -> deterministic replay -> export)', async () => {
    const TRUE_K = 18.0;
    const TRUE_C = 1.4;

    // 1. Construct versioned CommandAGI scene document with separated visual & collision geometry
    const sceneDocument = {
        schemaVersion: 'commandagi.scene-document.v1',
        sceneId: 'bench-smd-rig-01',
        revision: 1,
        scene: {
            bodies: [
                {
                    id: 'cart',
                    mass: 1.0,
                    springStiffness: 11.0,
                    dampingCoeff: 0.6,
                    visual: { mesh: 'assets/cart_highpoly.glb', material: 'anodized_alu' },
                    collision: { primitive: 'box', halfExtents: [0.1, 0.05, 0.05] },
                },
                {
                    id: 'rail',
                    visual: { mesh: 'assets/rail_render.glb' },
                    collision: { primitive: 'box', halfExtents: [1.0, 0.04, 0.04] },
                },
            ],
            joints: [{ id: 'cart_slider', type: 'prismatic', bodyA: 'rail', bodyB: 'cart' }],
            robots: [],
        },
        parameters: {
            spring_stiffness: {
                id: 'spring_stiffness',
                value: 11.0,
                priorMean: 11.0,
                priorStd: 5.0,
                bounds: [2.0, 40.0],
                unit: 'N/m',
                provenance: 'prior',
                targetPath: 'bodies.cart.springStiffness',
            },
            damping_coeff: {
                id: 'damping_coeff',
                value: 0.6,
                priorMean: 0.6,
                priorStd: 1.0,
                bounds: [0.05, 6.0],
                unit: 'N*s/m',
                provenance: 'prior',
                targetPath: 'bodies.cart.dampingCoeff',
            },
            rail_friction: {
                id: 'rail_friction',
                value: 0.15,
                priorMean: 0.15,
                priorStd: 0.1,
                bounds: [0.0, 1.0],
                unit: '1',
                provenance: 'prior',
            },
        },
    };

    const workbench = new InverseWorkbenchSession({ sceneDocument });
    const initialAuthHash = workbench.computeAuthoritativeHash();

    // 2. Import immutable empirical observations (training + held-out validation sets)
    const trainForce = t => 3.0 * Math.sin(2.5 * t);
    const valForce = t => -2.2 * Math.cos(3.7 * t);

    const trainObsFrames = simulateSmdRollout({ k: TRUE_K, c: TRUE_C, x0: 0.75, v0: -0.2, forceFn: trainForce, dt: 0.02, steps: 45, substeps: 2 });
    const valObsFrames = simulateSmdRollout({ k: TRUE_K, c: TRUE_C, x0: -0.5, v0: 0.6, forceFn: valForce, dt: 0.02, steps: 35, substeps: 2 });

    const importedTrain = workbench.importObservations(
        { frames: trainObsFrames },
        { format: 'sim-frames-json', metadata: { rig: 'bench-01', split: 'train' }, annotations: { regime: 'forced_oscillation' } }
    );
    const importedVal = workbench.importObservations(
        { frames: valObsFrames },
        { format: 'sim-frames-json', metadata: { rig: 'bench-01', split: 'held_out' } }
    );

    assert.equal(importedTrain.sha256.length, 64);
    assert.notEqual(importedTrain.sha256, importedVal.sha256);
    // Raw observations must be frozen / immutable
    assert.throws(() => { importedTrain.raw.frames[0].position[0] = 999; }, TypeError);

    // Separate inferred annotations do NOT mutate raw SHA-256
    workbench.annotateObservations(importedTrain.bundleId, { peakFrequencyHz: 0.68 });
    assert.equal(sha256Hex(canonicalJson(importedTrain.raw)), importedTrain.sha256);

    // 3. Inspect scene: scene graph, visual-vs-collision separation, annotations, parameter summary
    const inspection = workbench.inspectScene();
    assert.equal(inspection.documentMeta.revision, 1);
    assert.equal(inspection.sceneGraph.bodyCount, 2);
    assert.equal(inspection.sceneGraph.jointCount, 1);
    assert.equal(inspection.visualVsCollisionReport.strictlySeparated, true);
    assert.equal(inspection.visualVsCollisionReport.pairedSeparated, 2);
    assert.equal(inspection.annotations.length, 2);
    assert.equal(inspection.annotations[0].inferredAnnotations.peakFrequencyHz, 0.68);
    assert.equal(inspection.parameterUncertaintySummary.totalCount, 3);

    // 4. Select uncertain parameters for calibration
    assert.throws(() => workbench.selectParameters(['nonexistent_param']), /unknown parameter/);
    const sel = workbench.selectParameters(['spring_stiffness', 'damping_coeff']);
    assert.deepEqual(sel.selectedParamIds, ['spring_stiffness', 'damping_coeff']);

    // 5. Compare rollouts (prior vs observed)
    const rolloutTrainFn = ({ params, fidelityProfile }) => simulateSmdRollout({
        k: params.spring_stiffness,
        c: params.damping_coeff,
        x0: 0.75,
        v0: -0.2,
        forceFn: trainForce,
        dt: 0.02,
        steps: 45,
        substeps: fidelityProfile?.substeps ?? 2,
    });
    const rolloutValFn = ({ params, fidelityProfile }) => simulateSmdRollout({
        k: params.spring_stiffness,
        c: params.damping_coeff,
        x0: -0.5,
        v0: 0.6,
        forceFn: valForce,
        dt: 0.02,
        steps: 35,
        substeps: fidelityProfile?.substeps ?? 2,
    });

    const priorSim = rolloutTrainFn({ params: { spring_stiffness: 11.0, damping_coeff: 0.6 } });
    const cmpPrior = await workbench.compareRollouts({ observed: importedTrain.bundleId, simulated: priorSim });
    assert.equal(cmpPrior.timeline.length, 45);
    assert.ok(cmpPrior.modalities.position.rmse > 0.05);
    assert.ok(cmpPrior.modalities.velocity.rmse > 0.1);
    assert.ok(cmpPrior.summary.rmse > 0.05);

    // 6. Run calibration inside isolated clone — verify leakage guard first!
    await assert.rejects(
        () => workbench.runCalibration({
            observations: importedTrain.bundleId,
            rolloutFn: rolloutTrainFn,
            independentValidation: { observations: importedTrain.bundleId, rolloutFn: rolloutTrainFn },
            fidelityProfile: 'standard',
            seed: 1337,
        }),
        err => err.code === 'DATA_LEAKAGE_OBSERVATION_REUSE'
    );

    const calRun = await workbench.runCalibration({
        observations: importedTrain.bundleId,
        rolloutFn: rolloutTrainFn,
        independentValidation: { observations: importedVal.bundleId, rolloutFn: rolloutValFn },
        fidelityProfile: 'standard',
        seed: 1337,
        maxIterations: 35,
        priorWeight: 1e-4,
    });

    assert.equal(calRun.status, 'pending_review');
    assert.equal(calRun.authoritativeUnchanged, true);
    assert.equal(calRun.authoritativeHashBefore, initialAuthHash);
    assert.equal(calRun.authoritativeHashAfter, initialAuthHash);
    assert.equal(workbench.computeAuthoritativeHash(), initialAuthHash);

    // Converged closely to ground truth (k = 18.0, c = 1.4)
    assert.ok(Math.abs(calRun.posterior.mean.spring_stiffness - TRUE_K) < 0.05, `Expected k ~ 18.0, got ${calRun.posterior.mean.spring_stiffness}`);
    assert.ok(Math.abs(calRun.posterior.mean.damping_coeff - TRUE_C) < 0.05, `Expected c ~ 1.4, got ${calRun.posterior.mean.damping_coeff}`);
    assert.ok(calRun.posterior.std.spring_stiffness < 5.0);
    assert.ok(calRun.posterior.std.damping_coeff < 1.0);
    assert.equal(calRun.posterior.correlationMatrix.length, 2);
    assert.equal(calRun.posterior.correlationMatrix[0][0], 1);
    assert.equal(calRun.posterior.correlationMatrix[1][1], 1);
    assert.equal(calRun.identifiability.fullRank, true);
    assert.equal(calRun.identifiability.numericalRank, 2);
    assert.equal(calRun.independentValidation.passed, true);
    assert.ok(calRun.independentValidation.posteriorRmse < 0.01);
    assert.ok(calRun.independentValidation.relativeRmseImprovement > 0.9);

    // 7. CRITICAL GATE CHECK: Unapproved updates MUST NOT mutate authoritative scene or exported world!
    const preApprovalExport = workbench.exportCalibratedWorld();
    assert.equal(preApprovalExport.revision, 1);
    assert.equal(preApprovalExport.parameters.spring_stiffness.value, 11.0);
    assert.equal(preApprovalExport.parameters.spring_stiffness.provenance, 'prior');
    assert.equal(preApprovalExport.scene.bodies[0].springStiffness, 11.0);
    assert.deepEqual(preApprovalExport.calibrationProvenance.excludedPendingRunIds, [calRun.runId]);
    assert.equal(preApprovalExport.calibrationProvenance.approvedRunIds.length, 0);

    // 8. Propose active EIG measurements for operator review
    const measurements = await workbench.proposeMeasurements({
        runId: calRun.runId,
        budget: 3,
        candidateExperiments: [
            {
                id: 'idle_zero_excitation',
                label: 'Zero-force resting check',
                cost: 1.0,
                rolloutFn: ({ params }) => simulateSmdRollout({ k: params.spring_stiffness, c: params.damping_coeff, x0: 0, v0: 0, forceFn: () => 0, steps: 20 }),
            },
            {
                id: 'chirp_high_amplitude',
                label: 'High-amplitude chirp sweep',
                cost: 1.5,
                rolloutFn: ({ params }) => simulateSmdRollout({ k: params.spring_stiffness, c: params.damping_coeff, x0: 1.2, v0: 0.5, forceFn: t => 6.0 * Math.sin((2 + 4 * t) * t), steps: 30 }),
            },
            {
                id: 'step_impulse',
                label: 'Unit step release',
                cost: 1.0,
                rolloutFn: ({ params }) => simulateSmdRollout({ k: params.spring_stiffness, c: params.damping_coeff, x0: 0.5, v0: 0, forceFn: () => 0, steps: 20 }),
            },
        ],
    });
    assert.ok(measurements.proposals.length >= 2);
    // Informative excitation must strictly outrank zero-excitation resting check
    assert.notEqual(measurements.proposals[0].experimentId, 'idle_zero_excitation');
    assert.ok(measurements.proposals[0].expectedInformationGainBits > 0);

    // 9. Explicit human/operator approval gate with cryptographic provenance
    const approval = workbench.approveParameterUpdate({
        runId: calRun.runId,
        approvedBy: 'person:jacob',
        note: 'Verified held-out RMSE < 0.01 and full-rank identifiability',
    });
    assert.equal(approval.decision, 'approved');
    assert.equal(approval.sourceRunId, calRun.runId);
    assert.equal(approval.approvedBy, 'person:jacob');
    assert.equal(approval.beforeHash, initialAuthHash);
    assert.notEqual(approval.afterHash, initialAuthHash);
    assert.equal(approval.revision, 2);
    assert.equal(approval.certificateDigest.length, 64);

    // Double approval is refused
    assert.throws(
        () => workbench.approveParameterUpdate({ runId: calRun.runId, approvedBy: 'person:jacob' }),
        /already in status "approved"/
    );

    // 10. Compare fidelity profiles (rl_fast vs standard vs reference_audit)
    const fidelityReport = await workbench.compareFidelityProfiles({
        profiles: ['rl_fast', 'standard', 'reference_audit'],
        observations: importedTrain.bundleId,
        rolloutFactory: (profile, { params }) => simulateSmdRollout({
            k: params.spring_stiffness,
            c: params.damping_coeff,
            x0: 0.75,
            v0: -0.2,
            forceFn: trainForce,
            dt: 0.02,
            steps: 45,
            substeps: profile.substeps,
        }),
    });
    assert.equal(fidelityReport.referenceProfileId, 'reference_audit');
    assert.equal(fidelityReport.profiles.length, 3);
    const refProf = fidelityReport.profiles.find(p => p.profileId === 'reference_audit');
    const stdProf = fidelityReport.profiles.find(p => p.profileId === 'standard');
    const fastProf = fidelityReport.profiles.find(p => p.profileId === 'rl_fast');
    assert.equal(refProf.numericalDivergence.rmseVsReference, 0);
    assert.ok(stdProf.numericalDivergence.rmseVsReference <= fastProf.numericalDivergence.rmseVsReference + 1e-9);
    assert.ok(fidelityReport.stabilityReport.calibrationStabilityScore > 0.9);

    // 11. Deterministically replay the calibration run (even AFTER scene revision bumped to 2!)
    const replay = await workbench.replayCalibrationRun(calRun.runId);
    assert.equal(replay.reproducible, true);
    assert.equal(replay.digestMatch, true);
    assert.equal(replay.maxParameterDiff, 0);
    assert.equal(replay.maxStdDiff, 0);
    assert.equal(replay.lossDiff, 0);

    // 12. Export calibrated executable world & verify hash-chained runStream integrity
    const exported = workbench.exportCalibratedWorld();
    assert.equal(exported.schemaVersion, 'commandagi.calibrated-world.v1');
    assert.equal(exported.revision, 2);
    assert.equal(exported.parameters.spring_stiffness.provenance, 'inferred');
    assert.equal(exported.parameters.damping_coeff.provenance, 'inferred');
    assert.equal(exported.parameters.rail_friction.provenance, 'prior'); // unselected param remains prior!
    assert.ok(Math.abs(exported.scene.bodies[0].springStiffness - TRUE_K) < 0.05);
    assert.ok(Math.abs(exported.executable.values.spring_stiffness - TRUE_K) < 0.05);
    assert.equal(exported.parameters.spring_stiffness.uncertaintyBounds.ci95.length, 2);
    assert.equal(exported.independentValidationCertificate.verified, true);
    assert.equal(exported.calibrationProvenance.approvals.length, 1);
    assert.equal(exported.calibrationProvenance.excludedPendingRunIds.length, 0);

    // Verify tamper-evident hash chain across entire runStream
    const stream = workbench.getRunStream();
    assert.ok(stream.length >= 10);
    for (let i = 1; i < stream.length; i++) {
        assert.equal(stream[i].seq, stream[i - 1].seq + 1);
        assert.equal(stream[i].prevHash, stream[i - 1].entryHash);
    }

    // 13. JSON-RPC 2.0 readiness check
    const rpcOk = await workbench.handleRpc({ jsonrpc: '2.0', id: 7, method: 'inspectScene', params: {} });
    assert.equal(rpcOk.id, 7);
    assert.equal(rpcOk.result.documentMeta.revision, 2);
    const rpcNotFound = await workbench.handleRpc({ jsonrpc: '2.0', id: 8, method: 'unknownMethod', params: {} });
    assert.equal(rpcNotFound.error.code, -32601);
});

test('Section 12: InverseWorkbenchSession works cleanly with duck-typed sibling modules (parameterRegistry, optimizer, residualEvaluator, planner)', async () => {
    const updatedCalls = [];
    const mockParameterRegistry = {
        list: () => [{ id: 'friction_mu', value: 0.4, priorMean: 0.4, priorStd: 0.2, bounds: [0.05, 1.5], unit: '1' }],
        update: (id, patch) => updatedCalls.push({ id, patch }),
    };

    const session = new InverseWorkbenchSession({
        sceneId: 'duck-typed-rig',
        scene: { bodies: [{ id: 'block', visual: { mesh: 'b.glb' }, collision: { primitive: 'box' } }] },
        parameterRegistry: mockParameterRegistry,
    });

    const obs = session.importObservations([{ t: 0, x: 0 }, { t: 0.1, x: 0.2 }]);

    // Duck-typed residualEvaluator
    const cmp = await session.compareRollouts({
        observed: obs.bundleId,
        simulated: [{ t: 0, x: 0 }, { t: 0.1, x: 0.25 }],
        residualEvaluator: {
            evaluate: () => ({ timeline: [{ step: 0, rmse: 0 }, { step: 1, rmse: 0.05 }], modalities: { x: { rmse: 0.035 } }, summary: { rmse: 0.035, mae: 0.025, maxError: 0.05, r2: 0.9 } }),
        },
    });
    assert.equal(cmp.summary.rmse, 0.035);

    // Duck-typed optimizer
    const run = await session.runCalibration({
        observations: obs.bundleId,
        optimizer: {
            optimize: async ({ paramIds }) => ({
                posterior: {
                    mean: { [paramIds[0]]: 0.58 },
                    std: { [paramIds[0]]: 0.04 },
                    covariance: [[0.0016]],
                    correlationMatrix: [[1]],
                },
                identifiability: { fullRank: true, numericalRank: 1, parameterCount: 1 },
                initialLoss: 0.5,
                finalLoss: 0.01,
            }),
        },
        seed: 77,
    });
    assert.equal(run.posterior.mean.friction_mu, 0.58);

    // Duck-typed planner
    const plan = await session.proposeMeasurements({
        candidateExperiments: [{ id: 'tilt_ramp_30deg' }],
        planner: {
            propose: async ({ candidateExperiments }) => candidateExperiments.map((e, i) => ({
                rank: i + 1,
                experimentId: e.id,
                expectedInformationGainBits: 2.34,
                cost: 1.0,
            })),
        },
    });
    assert.equal(plan.proposals[0].experimentId, 'tilt_ramp_30deg');
    assert.equal(plan.proposals[0].expectedInformationGainBits, 2.34);

    // Approving propagates back into injected parameterRegistry
    session.approveParameterUpdate({ runId: run.runId, approvedBy: 'person:tester' });
    assert.equal(updatedCalls.length, 1);
    assert.equal(updatedCalls[0].id, 'friction_mu');
    assert.equal(updatedCalls[0].patch.provenance, 'inferred');
    assert.equal(updatedCalls[0].patch.value, 0.58);
});

test('Edge cases: save/load roundtrips, recorded-trace counterexample discovery, rejection gate, partial approval & conflated visual/collision audit', async () => {
    // 1. Digital save/load roundtrip + recorded-trace counterexample discovery
    const d1 = new DigitalAppTransitionModel({ name: 'roundtrip-digital' });
    const sA = { screen: 'login', route: '/login', focusedWidget: 'submit', domStateHash: 'h1', appFlags: {} };
    const sB = { screen: 'dashboard', route: '/app', focusedWidget: 'nav', domStateHash: 'h2', appFlags: {} };
    const sErr = { screen: 'error_2fa', route: '/2fa', focusedWidget: 'otp_input', domStateHash: 'h3', appFlags: { requires2fa: true } };
    const act = { type: 'submit', target: 'login_form' };
    d1.observeTransition({ fromState: sA, action: act, toState: sB, latencyMs: 50 });

    const d2 = new DigitalAppTransitionModel().load(d1.save());
    assert.equal(d2.predict(sA, act).mostLikely.toState.screen, 'dashboard');

    const identifier = new TransitionSystemIdentifier();
    const ceRec = identifier.discoverCounterexamples(
        d2,
        [[{ fromState: sA, action: act, toState: sErr, observables: { code: 403 } }]],
        [[act]],
        { refine: true }
    );
    assert.equal(ceRec.found, true);
    assert.equal(ceRec.counterexamples[0].observed.screen, 'error_2fa');
    assert.equal(d2.predict(sA, act).observations, 2);

    // 2. Physical save/load roundtrip
    const p1 = new PhysicalTransitionAdapter({
        name: 'roundtrip-phys',
        stepFn: stepSpringMassDamper,
        dt: 0.02,
        stateNames: ['x', 'v'],
        stateUnits: ['m', 'm/s'],
        actionNames: ['F'],
        actionUnits: ['N'],
        ensemble: [
            { id: 'h1', params: { m: 1, k: 10, c: 1 } },
            { id: 'h2', params: { m: 1, k: 20, c: 2 } },
        ],
    });
    const nextTrue = stepSpringMassDamper([0.5, 0], [1], { m: 1, k: 20, c: 2 }, 0.02);
    p1.observeTransition({ fromState: [0.5, 0], action: [1], toState: nextTrue });
    const p2 = p1.clone();
    assert.deepEqual(p2.getPosteriorSummary().mean, p1.getPosteriorSummary().mean);

    // 3. Workbench visual-vs-collision conflation audit, rejection gate, and partial param approval
    const wb = new InverseWorkbenchSession({
        sceneId: 'audit-scene',
        scene: {
            bodies: [
                { id: 'good_body', visual: { mesh: 'a.glb' }, collision: { primitive: 'sphere' } },
                { id: 'conflated_body', shape: { mesh: 'same.glb' } },
            ],
        },
        parameters: {
            p1: { value: 1.0, priorMean: 1.0, priorStd: 0.5 },
            p2: { value: 2.0, priorMean: 2.0, priorStd: 0.5 },
        },
    });
    const insp = wb.inspectScene();
    assert.equal(insp.visualVsCollisionReport.strictlySeparated, false);
    assert.equal(insp.visualVsCollisionReport.sharedUnseparated, 1);

    const obs = wb.importObservations([{ t: 0, y: 1.5 }]);
    const runToReject = await wb.runCalibration({
        observations: obs.bundleId,
        optimizer: async () => ({ posterior: { mean: { p1: 1.4, p2: 2.6 }, std: { p1: 0.1, p2: 0.1 } } }),
        seed: 1,
    });
    const rej = wb.approveParameterUpdate({ runId: runToReject.runId, approvedBy: 'person:reviewer', reject: true, note: 'insufficient data' });
    assert.equal(rej.decision, 'rejected');
    assert.equal(wb.exportCalibratedWorld().revision, 1);
    assert.equal(wb.exportCalibratedWorld().parameters.p1.value, 1.0);

    // Partial approval: approve ONLY p1, leaving p2 untouched with provenance 'prior'
    const runPartial = await wb.runCalibration({
        observations: obs.bundleId,
        optimizer: async () => ({ posterior: { mean: { p1: 1.5, p2: 2.8 }, std: { p1: 0.05, p2: 0.4 } } }),
        seed: 2,
    });
    wb.approveParameterUpdate({ runId: runPartial.runId, approvedBy: 'person:reviewer', paramIds: ['p1'] });
    const exp = wb.exportCalibratedWorld();
    assert.equal(exp.revision, 2);
    assert.equal(exp.parameters.p1.value, 1.5);
    assert.equal(exp.parameters.p1.provenance, 'inferred');
    assert.equal(exp.parameters.p2.value, 2.0);
    assert.equal(exp.parameters.p2.provenance, 'prior');
});
