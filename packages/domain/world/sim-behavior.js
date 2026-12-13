/**
 * DEVICE-BROUGHT BEHAVIOR & INTERNAL SYSTEMS (docs/formats.md § simulations, device-brought behavior):
 * any `<device>` definition can bring its own default control policy (`behavior`), internal continuous dynamics
 * (`systems`: ODEs, reaction networks, lumped networks, neuron populations), and (for human/biological devices)
 * parameterizable `physiology`, `mind`, and `muscles`.
 *
 * When `placeBodyRobots()` places a unit in a scene:
 *   - Device-declared `systems` are lowered into `scene.systems` under `<unit>-<sys.id>`, substituting `$unit` in
 *     equations and merging any placement-level `state` overrides.
 *   - Human `physiology` (from `definition.physiology` or `entry.physiology`) is lowered as `<unit>-phys`.
 *   - Device-declared `behavior` is lowered into `scene.policies` as `<unit>-behavior` unless the scene already
 *     declares a driving policy for that `unit` or the placement sets `behavior: false`.
 *
 * Pure: no DOM, no network, no engine.
 */
import { buildPhysiologySystem, physiologyProblems, resolvePhysiology, mindProblems, muscleProblems } from './sim-human-state.js';

const ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
const finite = x => typeof x === 'number' && Number.isFinite(x);
const DEVICE_SYSTEM_KINDS = Object.freeze(['ode', 'reactions', 'neurons', 'network']);
const BEHAVIOR_KINDS = Object.freeze(['humanoid', 'animal', 'locomotion', 'vehicle', 'skills', 'pick-place', 'conveyor', 'jump', 'drive', 'follow', 'gait', 'floor']);

/** Validate a device-level or placement-level `behavior` declaration. Returns list of problems ([] when clean). */
export function behaviorProblems(behavior, where = 'behavior') {
    if (behavior === undefined || behavior === null || behavior === false)
        return [];
    if (typeof behavior !== 'object' || Array.isArray(behavior))
        return [`${where}: behavior is false or a policy template object ({ kind, hz?, routine?, repeat?, ... })`];
    const out = [];
    if (behavior.kind !== undefined && !BEHAVIOR_KINDS.includes(behavior.kind))
        out.push(`${where}.kind: must be one of ${BEHAVIOR_KINDS.join(', ')}`);
    if (behavior.hz !== undefined && !(finite(behavior.hz) && behavior.hz > 0 && behavior.hz <= 1000))
        out.push(`${where}.hz: must be a positive number up to 1000`);
    if (behavior.lookahead !== undefined && !(finite(behavior.lookahead) && behavior.lookahead >= 0))
        out.push(`${where}.lookahead: must be 0 or more seconds`);
    if (behavior.repeat !== undefined && typeof behavior.repeat !== 'boolean')
        out.push(`${where}.repeat: must be true or false`);
    return out;
}

/** Validate a device definition's `systems` list (template systems lowered per placed unit). */
export function deviceSystemsProblems(systems, where = 'systems') {
    if (systems === undefined)
        return [];
    if (!Array.isArray(systems))
        return [`${where}: systems must be a list of system templates ({ id, kind, ... })`];
    const out = [], seen = new Set();
    for (const [i, sys] of systems.entries()) {
        const w = `${where}[${i}]`;
        if (!sys || typeof sys !== 'object' || Array.isArray(sys)) {
            out.push(`${w}: must be an object`);
            continue;
        }
        if (!ID.test(sys.id ?? '') || seen.has(sys.id))
            out.push(`${w}: id must be a unique kebab-case identifier`);
        else
            seen.add(sys.id);
        if (!DEVICE_SYSTEM_KINDS.includes(sys.kind))
            out.push(`${w}: kind must be one of ${DEVICE_SYSTEM_KINDS.join(', ')}`);
    }
    return out;
}

/** Validate all device-brought behavior fields on a `<device>` definition (called from models.js validateDevices). */
export function deviceBehaviorProblems(def, where = 'device') {
    const out = [];
    if (def.behavior !== undefined) {
        if (def.behavior === false || !def.behavior || typeof def.behavior !== 'object' || !def.behavior.kind)
            out.push(`${where}: behavior must be an object with kind (${BEHAVIOR_KINDS.join(', ')})`);
        else
            out.push(...behaviorProblems(def.behavior, `${where}.behavior`));
    }
    if (def.systems !== undefined)
        out.push(...deviceSystemsProblems(def.systems, `${where}.systems`));
    if (def.physiology !== undefined)
        out.push(...physiologyProblems(def.physiology, `${where}.physiology`));
    if (def.mind !== undefined)
        out.push(...mindProblems(def.mind, `${where}.mind`));
    if (def.muscles !== undefined)
        out.push(...muscleProblems(def.muscles, `${where}.muscles`));
    return out;
}

/** Substitute `$unit` placeholders inside a device system template's string equations/values. */
function substituteUnit(v, unit) {
    if (typeof v === 'string')
        return v.replace(/\$unit\b/g, unit);
    if (Array.isArray(v))
        return v.map(x => substituteUnit(x, unit));
    if (v && typeof v === 'object')
        return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, substituteUnit(x, unit)]));
    return v;
}

/**
 * Lower a device's internal `systems` (and human `physiology`, if declared on device or placement) into scene systems.
 * Skips any id already declared in `existingIds` so explicit scene systems always win.
 */
export function lowerDeviceSystems(definition, entry, existingIds = new Set()) {
    const out = [];
    const unit = entry.id;
    const stateOverrides = entry.state && typeof entry.state === 'object' ? entry.state : {};

    for (const tpl of definition?.systems ?? []) {
        const id = `${unit}-${tpl.id}`;
        if (existingIds.has(id))
            continue;
        const sys = substituteUnit(structuredClone(tpl), unit);
        sys.id = id;
        const ov = stateOverrides[tpl.id];
        if (ov && typeof ov === 'object' && sys.kind === 'ode' && sys.state)
            for (const [k, v] of Object.entries(ov))
                if (k in sys.state && finite(v))
                    sys.state[k] = v;
        out.push(sys);
        existingIds.add(id);
    }

    // Human / biological physiology ODE system: lowered whenever device or placement enables `physiology`.
    const wantsPhys = entry.physiology !== false && (entry.physiology !== undefined || definition?.physiology !== undefined);
    if (wantsPhys) {
        const resolved = resolvePhysiology(definition?.physiology, entry.physiology);
        if (resolved) {
            const sys = buildPhysiologySystem(unit, resolved);
            if (!existingIds.has(sys.id)) {
                out.push(sys);
                existingIds.add(sys.id);
            }
        }
    }

    return out;
}

/**
 * Lower a device's default `behavior` into a scene policy for `entry.id`, unless:
 *   - `entry.behavior === false` (explicit opt-out)
 *   - `existingPolicies` already contains a policy driving `entry.id` (`p.unit === entry.id || p.robot === entry.id`)
 *   - neither `definition.behavior` nor `entry.behavior` declares a `kind`
 */
export function lowerDeviceBehavior(definition, entry, existingPolicies = []) {
    if (entry.behavior === false)
        return null;
    const unit = entry.id;
    if (existingPolicies.some(p => p?.unit === unit || p?.robot === unit))
        return null;
    const defB = definition?.behavior && typeof definition.behavior === 'object' ? definition.behavior : null;
    const entB = entry.behavior && typeof entry.behavior === 'object' ? entry.behavior : null;
    if (!defB && !entB)
        return null;
    const merged = { ...(defB ? structuredClone(defB) : {}), ...(entB ? structuredClone(entB) : {}) };
    if (!merged.kind)
        return null;
    const usedIds = new Set(existingPolicies.map(p => p?.id));
    let id = merged.id ?? `${unit}-behavior`;
    for (let n = 2; usedIds.has(id); n++)
        id = `${unit}-behavior-${n}`;
    const targetField = ['pick-place', 'conveyor', 'follow'].includes(merged.kind) ? 'robot' : 'unit';
    return {
        ...merged,
        id,
        [targetField]: unit,
    };
}
