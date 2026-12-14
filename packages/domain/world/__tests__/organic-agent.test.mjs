import test from 'node:test';
import assert from 'node:assert/strict';

import {
    OrganicAgentRuntime,
    OrganicAgentMind,
    OrganicMotorController,
    ORGANIC_MOTOR_JOINTS,
    perceiveWorld,
    evaluateMlpPolicy,
} from '../organic-agent.js';
import {
    WORKPLACE_PRESETS,
    buildWorkplaceEnvironment,
    HUMAN_LOOKS,
} from '../workplace-suite.js';
import { auditWorkstationGrounding } from '../office-workstation.js';
import { auditPhysicalIntegrity } from '../physical-integrity-audit.js';
import { bodySignedDistance } from '../human-biomechanics.js';

// ============================================================================
// 1. Zero Hardcoded Routines Across All 13 Presets + Grounding & Integrity
// ============================================================================

test('all 13 workplace presets have zero hardcoded idle/talk/sit routines and rich declarative humanAgents', () => {
    assert.equal(WORKPLACE_PRESETS.length, 13, 'expected all 13 workplace presets');

    for (const preset of WORKPLACE_PRESETS) {
        const ws = buildWorkplaceEnvironment({ preset, includeHumans: true });

        // Zero legacy scripted humanoid policies / canned talk or sit/stand macros
        assert.ok(Array.isArray(ws.humanPolicies), `${preset}: humanPolicies must remain an array`);
        assert.equal(ws.humanPolicies.length, 0, `${preset}: must have ZERO legacy scripted humanPolicies`);

        // Rich declarative organic humanAgents matching every human spawn
        assert.ok(Array.isArray(ws.humans) && ws.humans.length >= 2, `${preset}: expected at least 2 humans`);
        assert.ok(Array.isArray(ws.humanAgents), `${preset}: humanAgents must be returned`);
        assert.equal(ws.humanAgents.length, ws.humans.length, `${preset}: humanAgents count must match humans`);

        for (let i = 0; i < ws.humanAgents.length; i++) {
            const ha = ws.humanAgents[i];
            const h = ws.humans[i];
            assert.equal(ha.id, h.id, `${preset}: agent id mismatch`);
            assert.equal(ha.at[2], 0.0, `${preset}/${ha.id}: spawn must be grounded at z=0`);
            assert.equal(typeof ha.role, 'string');
            assert.ok(ha.role.length > 0, `${preset}/${ha.id}: role required`);
            assert.ok(Array.isArray(ha.goals) && ha.goals.length >= 1, `${preset}/${ha.id}: semantic goals required`);
            assert.ok(Array.isArray(ha.beliefs) && ha.beliefs.length >= 1, `${preset}/${ha.id}: initial beliefs required`);
            assert.ok(ha.traits && typeof ha.traits.openness === 'number', `${preset}/${ha.id}: Big-5 traits required`);
            assert.ok(ha.vocalProfile && ha.vocalProfile.pitchHz > 60, `${preset}/${ha.id}: vocalProfile required`);
            assert.equal(ha.routine, undefined, `${preset}/${ha.id}: must NOT contain canned routine array`);
            assert.equal(ha.activity, undefined, `${preset}/${ha.id}: must NOT contain hardcoded activity macro`);
        }

        // 100% grounding & physical integrity preserved across all 13 presets
        const grounding = auditWorkstationGrounding(ws.bodies);
        assert.equal(grounding.ok, true, `${preset}: grounding violations: ${JSON.stringify(grounding.violations)}`);

        const integrity = auditPhysicalIntegrity({
            bodies: ws.bodies,
            constraints: ws.constraints,
            contacts: ws.contacts,
            cadBodyLooks: ws.cadBodyLooks,
        });
        assert.equal(integrity.ok, true, `${preset}: physical integrity failed: ${JSON.stringify(integrity.errors)}`);

        // Verify includeHumans: false stays clean
        const noHumans = buildWorkplaceEnvironment({ preset, includeHumans: false });
        assert.equal(noHumans.humans.length, 0);
        assert.equal(noHumans.humanPolicies.length, 0);
        assert.equal(noHumans.humanAgents.length, 0);
    }

    // Smoke-test instantiating OrganicAgentRuntime directly from modern_office humanAgents
    const office = buildWorkplaceEnvironment({ preset: 'modern_office', includeHumans: true });
    const rt = new OrganicAgentRuntime({ agents: office.humanAgents, seed: 7 });
    for (let k = 0; k < 20; k++) {
        const res = rt.step({ dt: 1 / 60, worldBodies: office.bodies });
        assert.equal(res.agents.maya.pelvisAssist, false);
        assert.equal(res.agents.marcus.pelvisAssist, false);
    }
});

// ============================================================================
// 2. Acoustic Orienting Counterfactual (Left vs Silent Control vs Right)
// ============================================================================

test('acoustic orienting counterfactual: left sound turns left, silent stays straight, right sound turns right', () => {
    const makeAgentRuntime = () => new OrganicAgentRuntime({
        enableCloth: false,
        seed: 101,
        agents: [{
            id: 'maya',
            name: 'Maya',
            role: 'software_lead',
            at: [0.0, 0.0, 0.0],
            yaw: Math.PI / 2, // facing +Y: -X is LEFT (+yaw), +X is RIGHT (-yaw)
            look: HUMAN_LOOKS.maya,
            goals: [],
            beliefs: [],
        }],
    });

    const dt = 1 / 60;
    const steps = 45; // 0.75 s neuromuscular acquisition

    // Branch A: Loud impact sound on LEFT (x = -1.2 m)
    const rtLeft = makeAgentRuntime();
    for (let i = 0; i < steps; i++) {
        const events = i === 2
            ? [{ id: 'bang-left', position: [-1.2, 1.0, 1.5], splDb: 82, freqHz: 950, sourceKind: 'impact' }]
            : [];
        rtLeft.step({ dt, acousticEvents: events });
    }
    const leftTel = rtLeft.getAgentTelemetry('maya');

    // Branch B: Silent control (no acoustic events)
    const rtSilent = makeAgentRuntime();
    for (let i = 0; i < steps; i++) {
        rtSilent.step({ dt, acousticEvents: [] });
    }
    const silentTel = rtSilent.getAgentTelemetry('maya');

    // Branch C: Loud impact sound on RIGHT (x = +1.2 m)
    const rtRight = makeAgentRuntime();
    for (let i = 0; i < steps; i++) {
        const events = i === 2
            ? [{ id: 'bang-right', position: [1.2, 1.0, 1.5], splDb: 82, freqHz: 950, sourceKind: 'impact' }]
            : [];
        rtRight.step({ dt, acousticEvents: events });
    }
    const rightTel = rtRight.getAgentTelemetry('maya');

    // Branch D: Inaudible sub-noise whisper on left (20 dB SPL < 38 dB office ambient)
    const rtSubSnr = makeAgentRuntime();
    for (let i = 0; i < steps; i++) {
        const events = i === 2
            ? [{ id: 'whisper-left', position: [-1.2, 1.0, 1.5], splDb: 20, freqHz: 600, sourceKind: 'impact' }]
            : [];
        rtSubSnr.step({ dt, acousticEvents: events });
    }
    const subSnrTel = rtSubSnr.getAgentTelemetry('maya');

    assert.equal(leftTel.intention.action, 'attend_to', 'left sound must trigger bottom-up attend_to');
    assert.ok(leftTel.gaze.headYaw > 0.25, `expected left headYaw > +0.25 rad, got ${leftTel.gaze.headYaw}`);
    assert.ok(leftTel.gaze.torsoTwist > 0.05, `expected torso twist cascade to left, got ${leftTel.gaze.torsoTwist}`);

    assert.ok(Math.abs(silentTel.gaze.headYaw) < 0.05, `silent control must stay straight, got ${silentTel.gaze.headYaw}`);
    assert.equal(silentTel.intention.action, 'observe_idle');

    assert.equal(rightTel.intention.action, 'attend_to', 'right sound must trigger bottom-up attend_to');
    assert.ok(rightTel.gaze.headYaw < -0.25, `expected right headYaw < -0.25 rad, got ${rightTel.gaze.headYaw}`);
    assert.ok(rightTel.gaze.torsoTwist < -0.05, `expected torso twist cascade to right, got ${rightTel.gaze.torsoTwist}`);

    assert.ok(Math.abs(subSnrTel.gaze.headYaw) < 0.05, `sub-SNR sound must NOT orient agent, got ${subSnrTel.gaze.headYaw}`);
});

// ============================================================================
// 3. Visual & Acoustic Occlusion / Epistemic Isolation Counterfactual
// ============================================================================

test('visual and acoustic occlusion counterfactual: opaque wall blocks sight and speech; removing wall restores belief transfer', () => {
    const secretToken = 'BUILD_409_GREEN';
    const worldDisplays = [
        { id: 'status-display', kind: 'display', at: [0.0, 2.0, 1.5], shape: { type: 'box', hx: 0.25, hy: 0.04, hz: 0.16 } },
    ];

    const makePairRuntime = (withWall) => {
        const rt = new OrganicAgentRuntime({
            enableCloth: false,
            seed: 202,
            ambientNoiseRms: 0.012, // realistic busy room noise floor so heavy wall drops SNR < -3 dB!
            agents: [
                {
                    id: 'maya',
                    name: 'Maya',
                    role: 'software_lead',
                    at: [0.0, 2.0, 0.0],
                    yaw: -Math.PI / 2, // facing -Y toward Marcus
                    look: HUMAN_LOOKS.maya,
                    vocalProfile: { pitchHz: 210, level: 0.18 },
                    goals: [
                        { id: 'share-build', kind: 'communicate', description: 'Tell Marcus the build status', peerId: 'marcus', topic: 'build', priority: 0.9, targetPos: [0, 0, 1.6] },
                    ],
                    beliefs: [
                        { id: 'maya-secret', topic: 'build', statement: `Deployment ${secretToken} passed staging verification.` },
                    ],
                },
                {
                    id: 'marcus',
                    name: 'Marcus',
                    role: 'systems_engineer',
                    at: [0.0, 0.0, 0.0],
                    yaw: Math.PI / 2, // facing +Y toward Maya & status-display
                    look: HUMAN_LOOKS.marcus,
                    goals: [],
                    beliefs: [
                        { id: 'marcus-prior', topic: 'infra', statement: 'Waiting for build confirmation.' },
                    ],
                },
            ],
        });
        if (withWall) {
            rt.addWall({
                id: 'opaque-partition',
                min: [-2.0, 0.95, 0.0],
                max: [2.0, 1.05, 2.8],
                attenuation: 0.98,
            });
        }
        return rt;
    };

    // Condition 1: Wall BETWEEN Maya and Marcus
    const rtBlocked = makePairRuntime(true);
    for (let i = 0; i < 120; i++) {
        rtBlocked.step({ dt: 1 / 60, worldBodies: worldDisplays });
    }
    const marcusBlocked = rtBlocked.getAgentTelemetry('marcus');
    assert.equal(marcusBlocked.perception.visibleAgentIds.includes('maya'), false, 'wall must block Marcus from seeing Maya');
    assert.equal(marcusBlocked.perception.visibleObjectIds.includes('status-display'), false, 'wall must block occluded display');

    // Even if Maya explicitly speaks behind the wall, SNR must drop below intelligibility and leak ZERO text!
    rtBlocked.speechBus.speak({
        speakerId: 'maya',
        text: `Deployment ${secretToken} passed staging verification.`,
        position: [0.0, 2.0, 1.56],
        forward: [0, -1, 0],
        to: 'marcus',
        profile: { level: 0.16 },
        t: rtBlocked.simTime,
    });
    for (let i = 0; i < 60; i++) {
        rtBlocked.step({ dt: 1 / 60, worldBodies: worldDisplays });
    }
    const marcusBlockedAfter = rtBlocked.getAgentTelemetry('marcus');
    const leakedBehindWall = marcusBlockedAfter.beliefs.some(b => b.statement.includes(secretToken));
    assert.equal(leakedBehindWall, false, 'ZERO telepathy: Marcus must NOT learn secret behind opaque acoustic wall!');

    // Verify raw bus transcription behind wall is unintelligible
    const blockedTranscripts = rtBlocked.speechBus.transcribeForListener(
        'marcus',
        { position: [0.0, 0.0, 1.67], forward: [0, 1, 0], up: [0, 0, 1] },
    );
    assert.ok(blockedTranscripts.length >= 1);
    assert.equal(blockedTranscripts[blockedTranscripts.length - 1].status, 'unintelligible');
    assert.equal(blockedTranscripts[blockedTranscripts.length - 1].text, '');

    // Condition 2: Remove the wall -> visual perception AND audible belief transfer both succeed!
    const rtOpen = makePairRuntime(false);
    // Run long enough for Maya to speak, finish her utterance, and Marcus to hear & reply!
    for (let i = 0; i < 300; i++) {
        rtOpen.step({ dt: 1 / 60, worldBodies: worldDisplays });
    }
    const marcusOpen = rtOpen.getAgentTelemetry('marcus');
    assert.equal(marcusOpen.perception.visibleAgentIds.includes('maya'), true, 'with wall removed, Marcus must visually see Maya');
    assert.equal(marcusOpen.perception.visibleObjectIds.includes('status-display'), true, 'with wall removed, Marcus must see display');

    const learnedOpen = marcusOpen.beliefs.some(b => b.statement.includes(secretToken));
    assert.equal(learnedOpen, true, 'with wall removed, Marcus must audibly hear Maya and update his private belief base');

    // Verify Marcus also responded on the physical SpeechBus after hearing Maya
    const marcusUtterances = rtOpen.speechBus.utterances.filter(u => u.speakerId === 'marcus');
    assert.ok(marcusUtterances.length >= 1, 'Marcus should organically reply after audibly receiving Maya update');
});

// ============================================================================
// 4. Proxemic Yielding Counterfactual (Robot Arm Intrusion vs Safe Distance)
// ============================================================================

test('proxemic yielding counterfactual: robot arm at 0.45 m triggers autonomous yield_space and verbal alert; 1.6 m produces zero evasion', () => {
    const makeRuntime = () => new OrganicAgentRuntime({
        enableCloth: false,
        seed: 303,
        agents: [{
            id: 'marcus',
            name: 'Marcus',
            role: 'systems_engineer',
            at: [0.0, 0.0, 0.0],
            yaw: Math.PI / 2, // facing +Y
            look: HUMAN_LOOKS.marcus,
            goals: [],
            beliefs: [],
        }],
    });

    const dt = 1 / 60;

    // Intrusion condition: robot arm enters personal space at y = 0.45 m
    const rtNear = makeRuntime();
    const nearRobot = [{
        id: 'robot-ee',
        kind: 'robot_ee',
        isRobot: true,
        at: [0.0, 0.45, 1.15],
        shape: { type: 'sphere', r: 0.08 },
    }];
    let sawYieldAction = false;
    for (let i = 0; i < 60; i++) {
        const res = rtNear.step({ dt, worldBodies: nearRobot });
        if (res.agents.marcus.intention.action === 'yield_space') sawYieldAction = true;
    }
    const nearTel = rtNear.getAgentTelemetry('marcus');
    const stepBackDist = Math.hypot(nearTel.pose.position[0] - 0.0, nearTel.pose.position[1] - 0.0);
    const nearAlerts = rtNear.speechBus.utterances.filter(u => u.speakerId === 'marcus');

    assert.equal(sawYieldAction, true, 'robot limb at 0.45 m must trigger yield_space');
    assert.ok(nearTel.pose.position[1] < -0.15, `Marcus should step back away from +Y robot arm, got y=${nearTel.pose.position[1]}`);
    assert.ok(stepBackDist > 0.15, `expected meaningful physical step-back > 0.15 m, got ${stepBackDist}`);
    assert.ok(nearAlerts.length >= 1, 'Marcus should verbally alert on SpatialSpeechBus when yielding to close robot arm');

    // Safe control: robot arm stays outside personal space at y = 1.60 m
    const rtFar = makeRuntime();
    const farRobot = [{
        id: 'robot-ee',
        kind: 'robot_ee',
        isRobot: true,
        at: [0.0, 1.60, 1.15],
        shape: { type: 'sphere', r: 0.08 },
    }];
    let sawYieldFar = false;
    for (let i = 0; i < 60; i++) {
        const res = rtFar.step({ dt, worldBodies: farRobot });
        if (res.agents.marcus.intention.action === 'yield_space') sawYieldFar = true;
    }
    const farTel = rtFar.getAgentTelemetry('marcus');
    const farDisp = Math.hypot(farTel.pose.position[0], farTel.pose.position[1]);
    const farAlerts = rtFar.speechBus.utterances.filter(u => u.speakerId === 'marcus');

    assert.equal(sawYieldFar, false, 'robot at 1.6 m must NOT trigger yield_space');
    assert.ok(farDisp < 1e-4, `expected zero displacement at safe distance, got ${farDisp}`);
    assert.equal(farAlerts.length, 0, 'expected zero verbal alerts at safe distance');
});

// ============================================================================
// 5. Physiological Fatigue, Homeostatic Weight-Shifting & Torque Derating
// ============================================================================

test('sustained standing builds real SI metabolic expenditure, triggers organic weight-shifting, fatigue torque derating, and seat-seeking', () => {
    const rt = new OrganicAgentRuntime({
        enableCloth: false,
        seed: 404,
        agents: [{
            id: 'maya',
            name: 'Maya',
            role: 'software_lead',
            at: [0.0, 0.0, 0.0],
            yaw: Math.PI / 2,
            look: HUMAN_LOOKS.maya,
            goals: [],
            beliefs: [],
        }],
    });

    const initialBio = rt.getAgent('maya').bio;
    const initBmrW = initialBio.metabolism.bmrWatts;
    const initShoulderCap = initialBio.joints.shoulder_r.admissibleMaxTorqueNm;

    // Phase 1: 25 s of sustained standing (no chair yet) -> real SI energy & organic weight shifts!
    const biasSamples = [];
    for (let i = 0; i < 25 * 20; i++) {
        rt.step({ dt: 0.05 });
        biasSamples.push(rt.getAgentTelemetry('maya').physiology.weightBias);
    }
    const midTel = rt.getAgentTelemetry('maya');
    assert.ok(midTel.physiology.metabolicPowerW > initBmrW, 'active standing metabolic power must exceed BMR');
    assert.ok(midTel.physiology.cumulativeEnergyKj > 1.5, `expected cumulative energy > 1.5 kJ, got ${midTel.physiology.cumulativeEnergyKj}`);
    assert.ok(midTel.physiology.staticLoad.weightShiftsCount >= 2, `expected >= 2 organic weight shifts, got ${midTel.physiology.staticLoad.weightShiftsCount}`);
    const minBias = Math.min(...biasSamples);
    const maxBias = Math.max(...biasSamples);
    assert.ok(maxBias > 0.15 && minBias < -0.15, `expected weight bias to alternate organically across legs, got [${minBias}, ${maxBias}]`);

    // Phase 2: Sustained supra-threshold load (e.g. carrying heavy hardware) -> local fatigue + physical torque derating!
    for (let i = 0; i < 600; i++) {
        rt.step({
            dt: 0.1,
            extraJointLoadsByAgent: {
                maya: {
                    shoulder_r: { torqueNm: 45, velocityRadS: 0.8 },
                    elbow_r: { torqueNm: 32, velocityRadS: 0.6 },
                    spine_lumbar: { torqueNm: 115, velocityRadS: 0.2 },
                    knee_l: { torqueNm: 95, velocityRadS: 0.2 },
                    knee_r: { torqueNm: 95, velocityRadS: 0.2 },
                },
            },
        });
    }
    const tiredAgent = rt.getAgent('maya');
    const tiredTel = rt.getAgentTelemetry('maya');
    assert.ok(tiredTel.physiology.fatigue > 0.50, `expected high fatigue after sustained load, got ${tiredTel.physiology.fatigue}`);
    assert.ok(tiredTel.physiology.torqueScale < 0.92, `expected fatigue to derate aggregate torqueScale, got ${tiredTel.physiology.torqueScale}`);
    assert.ok(
        tiredAgent.bio.joints.shoulder_r.admissibleMaxTorqueNm < initShoulderCap * 0.70,
        `expected right shoulder admissibleMaxTorqueNm to drop significantly (${tiredAgent.bio.joints.shoulder_r.admissibleMaxTorqueNm} vs ${initShoulderCap})`,
    );

    // Phase 3: Bring a visible seat into FOV -> fatigued agent autonomously selects `seek_seat` and sits down!
    const chairBody = [{
        id: 'chair-1',
        kind: 'seat',
        isSeat: true,
        at: [0.0, 1.2, 0.45],
        shape: { type: 'cylinder', r: 0.26, half: 0.23 },
    }];
    let soughtSeat = false;
    for (let i = 0; i < 10; i++) {
        const res = rt.step({ dt: 0.05, worldBodies: chairBody });
        if (res.agents.maya.intention.action === 'seek_seat') soughtSeat = true;
    }
    const seatedTel = rt.getAgentTelemetry('maya');
    assert.equal(soughtSeat, true, 'fatigued agent seeing an available seat should autonomously seek_seat');
    assert.equal(seatedTel.posture, 'seated', 'agent should transition to seated posture to recover');
});

// ============================================================================
// 6. Live NeDO Cloth, Live Klatt Speech Audio, Unassisted Balance, MLP Weights,
//    Custom Cognitive Backend & Bit-Exact `.save()`/`.load()` Determinism
// ============================================================================

test('live NeDO cloth, 24 kHz Klatt stereo speech audio, unassisted balance, MLP weights, custom backend & bit-exact save/load', () => {
    const rt = new OrganicAgentRuntime({
        sampleRate: 24000,
        enableCloth: true,
        seed: 505,
        agents: [
            {
                id: 'maya',
                name: 'Maya',
                role: 'software_lead',
                at: [-0.8, 0.0, 0.0],
                yaw: 0.0, // facing +X toward Marcus
                look: HUMAN_LOOKS.maya,
                garmentType: 'shirt',
                goals: [{ id: 'g1', kind: 'communicate', peerId: 'marcus', topic: 'deploy', priority: 0.85, description: 'Share deploy update' }],
                beliefs: [{ id: 'b1', topic: 'deploy', statement: 'All integration checks passed cleanly.' }],
            },
            {
                id: 'marcus',
                name: 'Marcus',
                role: 'systems_engineer',
                at: [0.8, 0.0, 0.0],
                yaw: Math.PI, // facing -X toward Maya
                look: HUMAN_LOOKS.marcus,
                garmentType: 'lab_coat',
                goals: [],
                beliefs: [{ id: 'secret-marcus', statement: 'PRIVATE_KEY_DO_NOT_LEAK' }],
            },
        ],
    });

    // Verify unassisted balance invariant (`pelvisAssist === false`)
    assert.equal(rt.getAgent('maya').motor.pelvisAssist, false);
    assert.equal(rt.getAgent('marcus').motor.pelvisAssist, false);

    // Step 12 frames so Maya initiates speech and NeDO cloth drapes cleanly
    let sawSpeakingViseme = false;
    let sawProsody = false;
    let speechAudioRms = 0;

    for (let i = 0; i < 20; i++) {
        rt.step({ dt: 1 / 60 });
        const mayaTel = rt.getAgentTelemetry('maya');
        if (mayaTel.viseme.jawOpen > 0.05) sawSpeakingViseme = true;
        if (mayaTel.prosodyDrive > 0.05) sawProsody = true;
        if (i === 12) {
            const audio = rt.renderSpeechAudio(1200, 24000, [0, -1.0, 1.5]);
            assert.equal(audio.sampleRate, 24000);
            assert.equal(audio.left.length, 1200);
            assert.equal(audio.right.length, 1200);
            assert.equal(audio.interleaved.length, 2400);
            speechAudioRms = Math.max(audio.rmsLeft, audio.rmsRight);
        }
    }

    assert.equal(sawSpeakingViseme, true, 'live Klatt speech must drive real synchronized lip-sync visemes');
    assert.equal(sawProsody, true, 'live speech RMS envelope must drive emergent prosodic arm articulation');
    assert.ok(speechAudioRms > 0.005, `expected audible stereo 24 kHz Klatt speech PCM, got RMS=${speechAudioRms}`);

    // Verify live NeDO cloth physics: finite vertices, non-zero torso contact force, zero penetration!
    for (const id of ['maya', 'marcus']) {
        const agent = rt.getAgent(id);
        const cloth = agent.garmentNedo;
        assert.ok(cloth && cloth.stepCount === 20, `${id}: NeDO cloth must step every tick`);
        let minSd = Infinity;
        for (let vi = 0; vi < cloth.set.count; vi++) {
            const x = cloth.set.x[3 * vi];
            const y = cloth.set.x[3 * vi + 1];
            const z = cloth.set.x[3 * vi + 2];
            assert.ok(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z), `${id}: non-finite cloth vertex`);
            const sd = bodySignedDistance(cloth.bodies[0], x, y, z);
            if (sd < minSd) minSd = sd;
        }
        assert.ok(minSd >= -1e-4, `${id}: cloth penetrated torso collider (minSd=${minSd})`);
        assert.ok(cloth.lastContactForceMagN > 0, `${id}: expected real non-zero body-cloth contact force`);

        // Verify unassisted CoM balance stayed upright
        const tel = rt.getAgentTelemetry(id);
        assert.equal(tel.pelvisAssist, false);
        assert.ok(Math.abs(tel.comBalance.pitchRad) < 0.15, `${id}: CoM pitch unstable`);
        assert.ok(Math.abs(tel.comBalance.rollRad) < 0.15, `${id}: CoM roll unstable`);
    }

    // Verify bit-exact deterministic `.save()` / `.load()` mid-run parity!
    const snapshotJson = JSON.stringify(rt.save());
    const rtClone = new OrganicAgentRuntime({ sampleRate: 24000, enableCloth: true, seed: 999 });
    rtClone.load(JSON.parse(snapshotJson));

    for (let k = 0; k < 15; k++) {
        const ev = k === 5 ? [{ id: 'ping', position: [0.0, 1.5, 1.4], splDb: 76, freqHz: 880, sourceKind: 'impact' }] : [];
        rt.step({ dt: 1 / 60, acousticEvents: ev });
        rtClone.step({ dt: 1 / 60, acousticEvents: ev });
    }

    const telOrig = rt.getAgentTelemetry();
    const telClone = rtClone.getAgentTelemetry();
    assert.deepEqual(telClone, telOrig, 'reloaded OrganicAgentRuntime must match uninterrupted run bit-for-bit');

    // Also verify bit-exact NeDO cloth vertex parity!
    const origX = rt.getAgent('maya').garmentNedo.set.x;
    const cloneX = rtClone.getAgent('maya').garmentNedo.set.x;
    let maxClothDiff = 0;
    for (let i = 0; i < origX.length; i++) {
        maxClothDiff = Math.max(maxClothDiff, Math.abs(origX[i] - cloneX[i]));
    }
    assert.equal(maxClothDiff, 0, `expected bit-exact cloth parity (0 diff), got ${maxClothDiff}`);

    // Verify pure-JS learned neural MLP motor policy weights (`loadMotorPolicyWeights`)
    const inDim = 10 + 2 * ORGANIC_MOTOR_JOINTS.length;
    const outDim = ORGANIC_MOTOR_JOINTS.length;
    const mlpWeights = {
        actionScale: 0.25,
        jointOrder: [...ORGANIC_MOTOR_JOINTS],
        layers: [
            {
                activation: 'tanh',
                weight: Array.from({ length: 8 }, (_, r) => Array.from({ length: inDim }, (_, c) => Math.sin(r * 3.1 + c * 0.7) * 0.15)),
                bias: Array(8).fill(0.05),
            },
            {
                activation: 'tanh',
                weight: Array.from({ length: outDim }, (_, r) => Array.from({ length: 8 }, (_, c) => Math.cos(r * 1.9 + c * 1.1) * 0.25)),
                bias: Array(outDim).fill(0.02),
            },
        ],
    };
    const mlpCheck = evaluateMlpPolicy(mlpWeights, new Array(inDim).fill(0.1));
    assert.equal(mlpCheck.length, outDim);
    assert.ok(mlpCheck.every(v => Number.isFinite(v) && Math.abs(v) <= 0.25));

    rtClone.loadMotorPolicyWeights('maya', mlpWeights);
    rtClone.step({ dt: 1 / 60 });
    const afterMlp = rtClone.getAgentTelemetry('maya');
    assert.ok(Object.values(afterMlp.joints).every(Number.isFinite), 'MLP policy joints must stay finite');

    // Verify pluggable custom cognitive backend hook & strict epistemic isolation of `obs`!
    let leakedPrivateToCustomBackend = false;
    let customBackendCalls = 0;
    rtClone.setCognitiveBackend('maya', (obs) => {
        customBackendCalls++;
        // Verify obs NEVER leaks Marcus's private belief!
        if (JSON.stringify(obs).includes('PRIVATE_KEY_DO_NOT_LEAK')) {
            leakedPrivateToCustomBackend = true;
        }
        return {
            action: 'attend_to',
            attentionPoint: [-0.8, 1.5, 1.6], // directly left of Maya (facing +X -> +Y is left!)
            reason: 'custom_llm_backend_override',
        };
    });
    for (let k = 0; k < 25; k++) rtClone.step({ dt: 1 / 60 });
    assert.ok(customBackendCalls > 0, 'custom cognitive backend must be invoked');
    assert.equal(leakedPrivateToCustomBackend, false, 'custom backend obs must NEVER contain another agent private belief');
    assert.equal(rtClone.getAgentTelemetry('maya').intention.reason, 'custom_llm_backend_override');
    assert.ok(rtClone.getAgentTelemetry('maya').gaze.headYaw > 0.25, 'custom backend attentionPoint must drive motor gaze cleanly');
});

// ============================================================================
// 7. Task-Driven Workspace Inspection & Silent Arm Settling (Zero Wave Loops)
// ============================================================================

test('task-driven workspace inspection marks goal achieved only after foveal egocentric vision, and silent arms settle without waving', () => {
    const equipment = [{
        id: 'lab-balance',
        kind: 'equipment',
        label: 'Analytical Balance',
        at: [-0.8, 1.4, 1.1],
        shape: { type: 'box', hx: 0.11, hy: 0.17, hz: 0.15 },
    }];

    const makeInspectRuntime = (withBlocker) => {
        const rt = new OrganicAgentRuntime({
            enableCloth: false,
            seed: 707,
            agents: [{
                id: 'drlin',
                name: 'Dr. Lin',
                role: 'principal_biochemist',
                at: [0.0, 0.0, 0.0],
                yaw: Math.PI / 2,
                look: HUMAN_LOOKS.dr_lin,
                goals: [{
                    id: 'verify-balance',
                    kind: 'inspect_target',
                    description: 'Visually confirm analytical balance draft shield',
                    targetId: 'lab-balance',
                    targetPos: [-0.8, 1.4, 1.1],
                    priority: 0.85,
                }],
                beliefs: [],
            }],
        });
        if (withBlocker) {
            rt.addWall({
                id: 'lab-divider',
                min: [-2.0, 0.70, 0.0],
                max: [2.0, 0.80, 2.5],
                attenuation: 0.95,
            });
        }
        return rt;
    };

    // Blocked: opaque divider prevents egocentric foveal confirmation -> goal remains 'active'
    const rtBlocked = makeInspectRuntime(true);
    for (let i = 0; i < 60; i++) rtBlocked.step({ dt: 1 / 60, worldBodies: equipment });
    const blockedTel = rtBlocked.getAgentTelemetry('drlin');
    assert.equal(blockedTel.goals[0].status, 'active', 'occluded equipment must NOT mark inspect goal achieved');
    assert.equal(blockedTel.beliefs.some(b => b.id === 'seen-lab-balance'), false);

    // Unobstructed: Dr. Lin turns gaze to lab-balance, confirms it in fovea, records belief & completes goal;
    // while silent, arms settle organically near neutral rest with zero scripted waving!
    const rtOpen = makeInspectRuntime(false);
    const armAngles = [];
    for (let i = 0; i < 75; i++) {
        rtOpen.step({ dt: 1 / 60, worldBodies: equipment });
        if (i >= 30) armAngles.push(rtOpen.getAgentTelemetry('drlin').joints.elbow_r);
    }
    const openTel = rtOpen.getAgentTelemetry('drlin');
    assert.equal(openTel.goals[0].status, 'achieved', 'unobstructed foveal vision must achieve inspect_target goal');
    assert.equal(openTel.beliefs.some(b => b.id === 'seen-lab-balance' && b.source === 'vision'), true);
    assert.equal(openTel.prosodyDrive, 0, 'silent agent must have zero co-speech prosody drive');
    const armSpread = Math.max(...armAngles) - Math.min(...armAngles);
    assert.ok(armSpread < 0.02, `silent arm should rest steadily without waving loops, got spread=${armSpread}`);
});

