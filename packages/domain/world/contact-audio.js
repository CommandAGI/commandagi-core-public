import { ModalAcousticEngine, plateModes, membraneModes } from './modal-acoustics.js';
import { MATERIALS } from './physical-mechanics.js';
import { StructuralVibrationEngine, MATERIAL_ALIASES, resolveMaterialSpec } from './structural-vibration.js';

export { StructuralVibrationEngine, MATERIAL_ALIASES, resolveMaterialSpec };

function softLimit(x, clipLimit = 0.98) {
    const kneeStart = clipLimit * 0.82;
    const ax = Math.abs(x);
    if (ax <= kneeStart) return x;
    const headroom = Math.max(1e-4, clipLimit - kneeStart);
    const limited = kneeStart + headroom * Math.tanh((ax - kneeStart) / headroom);
    return x >= 0 ? limited : -limited;
}

function legacyInferMaterialKey(id) {
    if (/paper|notebook/.test(id)) return 'bond_paper';
    if (/pan|fastener|rail|driver/.test(id)) return 'steel_s235';
    if (/desk|piano|pkey|cabinet|table/.test(id)) return 'oak_wood';
    if (id.startsWith('key-')) return 'pbt_plastic';
    return 'abs_plastic';
}

function nominalShellThickness(materialKey, hz, body) {
    const explicit = body.engineering?.thicknessM ?? body.thicknessM;
    if (typeof explicit === 'number' && explicit > 0) return explicit;
    const gauge = materialKey === 'oak_wood' ? 0.023
        : materialKey === 'bond_paper' ? 0.00012
        : materialKey === 'borosilicate_glass' ? 0.003
        : materialKey === 'steel_s235' || materialKey === 'aluminum_6061' ? 0.002
        : 0.001;
    return Math.min(2 * hz, gauge);
}

// Thin radiating skins, not solid blocks. Use scene footprint and nominal
// material gauge for hollow housings. Register lazily to avoid delay lines
// for hundreds of silent objects.
export class ContactAudio {
    constructor(bodies = [], keys = [], options = {}) {
        this.engine = new ModalAcousticEngine(options);
        this.vibration = new StructuralVibrationEngine({
            sampleRate: this.engine.sampleRate,
            seed: options?.seed ?? 1337,
            ...(options?.vibration ?? {}),
        });
        this.scene = new Map((bodies ?? []).map(b => [b.id, b]));
        this.keys = new Map((keys ?? []).map(k => [k.name, k.bodyId]));
        this.previous = new Map();
        this.inferredMaterialBodies = 0;
        this.inferredMaterialBodyIds = new Set();
        this.resolvedMaterials = new Map();
    }

    /**
     * Resolve a body's engineering material authoritatively from `body.material`,
     * `body.engineering?.material`, `body.grade`, or `body.engineering?.grade`.
     * Only falls back to legacy ID heuristics if the body omitted material metadata,
     * incrementing `inferredMaterialBodies` for audit visibility.
     */
    resolveBodyMaterial(body) {
        const candidates = [
            body.material,
            body.engineering?.material,
            body.grade,
            body.engineering?.grade,
        ];
        for (let i = 0; i < candidates.length; i++) {
            const resolved = resolveMaterialSpec(candidates[i]);
            if (resolved) return resolved;
        }
        const key = legacyInferMaterialKey(body.id ?? '');
        if (!this.inferredMaterialBodyIds.has(body.id)) {
            this.inferredMaterialBodyIds.add(body.id);
            this.inferredMaterialBodies = this.inferredMaterialBodyIds.size;
        }
        return { key, props: MATERIALS[key], source: 'inferred' };
    }

    source(id, position) {
        const body = this.scene.get(id);
        if (!body) return false;
        if (!this.engine.bodies.has(id)) {
            const { hx = 0.04, hy = 0.025, hz = 0.005, r } = body.shape ?? {};
            const isMembrane = id.startsWith('drum-head') || body.acousticKind === 'membrane';
            let modes;
            if (isMembrane) {
                const resolved = resolveMaterialSpec(body.material ?? body.engineering?.material);
                this.resolvedMaterials.set(id, {
                    material: resolved?.key ?? 'membrane',
                    source: resolved ? resolved.source : 'explicit',
                });
                modes = membraneModes({ radius: r, tension: 1450, arealDensity: 0.32 });
            } else {
                const resolved = this.resolveBodyMaterial(body);
                this.resolvedMaterials.set(id, {
                    material: resolved.key,
                    source: resolved.source,
                });
                const thickness = nominalShellThickness(resolved.key, hz, body);
                modes = plateModes({
                    ...resolved.props,
                    length: 2 * (r ?? hx),
                    width: 2 * (r ?? hy),
                    thickness,
                    maxM: 3,
                    maxN: 3,
                });
            }
            this.engine.registerBody(id, {
                modes,
                position: body.at ?? [0, 0, 0],
                radiationGain: 0.12,
            });
        }
        if (position) this.engine.bodies.get(id).position = position;
        return true;
    }

    registerStructure(id, config) {
        return this.vibration.registerStructure(id, config);
    }

    registerActuator(id, config) {
        return this.vibration.registerActuator(id, config);
    }

    stepActuators(actuatorStates, dt) {
        this.vibration.stepActuators(actuatorStates, dt);
    }

    endEffectorPerturbation(structureId) {
        return this.vibration.endEffectorPerturbation(structureId);
    }

    /**
     * Render unified binaural stereo audio mixing contact/modal/piano acoustics
     * (`ModalAcousticEngine`) with coupled actuator servo hum, gear-mesh whine,
     * and structural link radiation (`StructuralVibrationEngine`), without clipping.
     */
    renderBlock(nSamples, headEars = null) {
        const modal = this.engine.renderBlock(nSamples, headEars);
        const vib = this.vibration.renderActuatorAudio(nSamples, this.engine.sampleRate, headEars);
        const clipLimit = Math.max(0.05, this.engine.microphone?.clipLimit ?? 0.98);

        const left = new Float32Array(nSamples);
        const right = new Float32Array(nSamples);
        for (let i = 0; i < nSamples; i++) {
            const vL = vib.left[i];
            const vR = vib.right[i];
            left[i] = vL === 0 ? modal.left[i] : softLimit(modal.left[i] + vL, clipLimit);
            right[i] = vR === 0 ? modal.right[i] : softLimit(modal.right[i] + vR, clipLimit);
        }
        return { left, right };
    }

    contacts(reports, dt) {
        for (const { spec, state } of reports) {
            if (!spec.report) continue;
            const [, force, speed, x, y, z] = state;
            const onset = force - (this.previous.get(spec.id) ?? 0);
            this.previous.set(spec.id, force);
            if (!(force > 0) || !(onset > 0.05 || speed > 0.001)) continue;
            const ids = [spec.b].flat().filter(id => this.scene.has(id));
            const distance = id => Math.hypot(...this.scene.get(id).at.map((v, i) => v - state[i + 3]));
            const id = ids.length > 1 ? ids.sort((a, b) => distance(a) - distance(b))[0] : ids[0];
            if (!this.source(id, [x, y, z])) continue;
            if (onset > 0.05) {
                this.engine.exciteImpulse(id, onset * Math.PI / 2, null, dt);
                if (this.vibration.structures.has(id)) {
                    this.vibration.exciteStructure(id, onset * dt, { durationS: Math.max(dt, 0.001) });
                }
            }
            if (speed > 0.001) this.engine.exciteFriction(id, force, speed, 0.3, { durationS: dt });
        }
    }

    nativeContacts(hits, dt) {
        for (const id of this.active ?? []) if (!hits.has(id)) this.previous.delete(id);
        this.active = new Set(hits.keys());
        for (const [id, { force, speed, p }] of hits) {
            const onset = force - (this.previous.get(id) ?? 0);
            this.previous.set(id, force);
            if (!(onset > 0.05 || speed > 0.001) || !this.source(id, p)) continue;
            if (onset > 0.05) {
                this.engine.exciteImpulse(id, onset * Math.PI / 2, null, dt);
                if (this.vibration.structures.has(id)) {
                    this.vibration.exciteStructure(id, onset * dt, { durationS: Math.max(dt, 0.001) });
                }
            }
            if (speed > 0.001) this.engine.exciteFriction(id, force, speed, 0.3, { durationS: dt });
        }
    }

    event(e, dt) {
        const id = this.keys.get(e.key) ?? (e.kind.startsWith('mouse') ? 'mouse' :
            e.kind === 'switch_click' ? 'light-switch-plate' : e.kind === 'tact_click' ? 'breadboard-circuit' : null);
        if (!id || !this.source(id, e.pos)) return;
        if (e.speed) this.engine.exciteFriction(id, this.scene.get(id).mass * 9.81, e.speed, 0.35, { durationS: dt });
        else if (e.impulse) this.engine.exciteImpulse(id, e.impulse, null, 0.001);
    }
}
