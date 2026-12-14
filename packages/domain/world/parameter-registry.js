/**
 * Physical Parameter Registry for Inverse Multiphysics & System Identification
 * in CommandAGI (`core/packages/domain/world`).
 *
 * Pure ES module — zero DOM dependencies, zero external npm dependencies,
 * deterministic, strict SI units throughout (m, kg, s, rad, N, Pa, J, W, K, Ohm, V, A).
 *
 * Exports:
 *   - PROBLEM_TYPES                : Canonical inverse-problem taxonomy
 *   - PROVENANCE_KINDS             : Parameter provenance taxonomy
 *   - IDENTIFIABILITY_STATUS       : Practical identifiability statuses
 *   - PARAMETER_GROUPS             : Parameter role groups ('theta', 'psi', 'x0')
 *   - PARAMETER_DOMAINS            : Multiphysics parameter domains
 *   - PARAMETER_DOMAIN_CATALOG     : SI metadata & defaults per domain
 *   - ParameterSpec                : Validated physical parameter specification
 *   - PhysicalParameterRegistry    : Registry with shared groups, instance deltas, priors, posterior updates
 *   - extractParametersFromScene   : Pure extraction of parameters from a scene object
 *   - applyParametersToScene       : Pure deep-cloned scene update (never mutates input scene)
 */

// ---------------------------------------------------------------------------
// 1. Frozen Taxonomies
// ---------------------------------------------------------------------------

export const PROBLEM_TYPES = Object.freeze({
    STATE_ESTIMATION: 'state_estimation',
    INITIAL_CONDITION_ESTIMATION: 'initial_condition_estimation',
    PARAMETER_IDENTIFICATION: 'parameter_identification',
    SENSOR_CALIBRATION: 'sensor_calibration',
    SCENE_RECONSTRUCTION: 'scene_reconstruction',
    STRUCTURAL_MODEL_IDENTIFICATION: 'structural_model_identification',
    UNCERTAINTY_ESTIMATION: 'uncertainty_estimation',
    ONLINE_ADAPTATION: 'online_adaptation',
});

export const PROVENANCE_KINDS = Object.freeze({
    MEASURED: 'measured',
    INFERRED: 'inferred',
    MANUFACTURER_SPECIFIED: 'manufacturer_specified',
    ASSUMED: 'assumed',
    RANDOMIZED: 'randomized',
    UNKNOWN: 'unknown',
});

export const IDENTIFIABILITY_STATUS = Object.freeze({
    UNIDENTIFIED: 'unidentified',
    WEAKLY_IDENTIFIED: 'weakly_identified',
    IDENTIFIED: 'identified',
    DEGENERATE: 'degenerate',
});

export const PARAMETER_GROUPS = Object.freeze({
    THETA: 'theta',
    PSI: 'psi',
    X0: 'x0',
});

export const PARAMETER_DOMAINS = Object.freeze({
    MASS_INERTIA: 'mass_inertia',
    GEOMETRY_TOLERANCE: 'geometry_tolerance',
    JOINT_KINEMATICS: 'joint_kinematics',
    ACTUATOR_DYNAMICS: 'actuator_dynamics',
    CONTACT_TRIBOLOGY: 'contact_tribology',
    STRUCTURAL_ELASTICITY: 'structural_elasticity',
    VIBRATION_MODES: 'vibration_modes',
    THERMAL: 'thermal',
    FLUID: 'fluid',
    ELECTRICAL: 'electrical',
    SENSOR_OPTICAL: 'sensor_optical',
    SENSOR_ACOUSTIC: 'sensor_acoustic',
    SENSOR_IMU: 'sensor_imu',
});

export const PARAMETER_DOMAIN_CATALOG = Object.freeze({
    [PARAMETER_DOMAINS.MASS_INERTIA]: Object.freeze({
        defaultGroup: PARAMETER_GROUPS.THETA,
        fields: Object.freeze(['mass', 'density', 'com', 'inertia']),
        units: Object.freeze({ mass: 'kg', density: 'kg/m^3', com: 'm', inertia: 'kg*m^2' }),
    }),
    [PARAMETER_DOMAINS.GEOMETRY_TOLERANCE]: Object.freeze({
        defaultGroup: PARAMETER_GROUPS.THETA,
        fields: Object.freeze(['hx', 'hy', 'hz', 'r', 'half', 'length', 'width', 'thickness', 'tolerance']),
        units: Object.freeze({ hx: 'm', hy: 'm', hz: 'm', r: 'm', half: 'm', length: 'm', width: 'm', thickness: 'm', tolerance: 'm' }),
    }),
    [PARAMETER_DOMAINS.JOINT_KINEMATICS]: Object.freeze({
        defaultGroup: PARAMETER_GROUPS.THETA,
        fields: Object.freeze(['axis', 'anchor_a', 'anchor_b', 'limits', 'damping', 'backlash', 'pitch']),
        units: Object.freeze({ axis: '1', anchor_a: 'm', anchor_b: 'm', limits: 'rad', damping: 'N*m*s/rad', backlash: 'rad', pitch: 'm/turn' }),
    }),
    [PARAMETER_DOMAINS.ACTUATOR_DYNAMICS]: Object.freeze({
        defaultGroup: PARAMETER_GROUPS.THETA,
        fields: Object.freeze(['kp', 'kd', 'stiffness', 'damping', 'max', 'max_speed', 'latency', 'efficiency', 'gear_ratio', 'friction']),
        units: Object.freeze({ kp: 'N*m/rad', kd: 'N*m*s/rad', stiffness: 'N*m/rad', damping: 'N*m*s/rad', max: 'N*m', max_speed: 'rad/s', latency: 's', efficiency: '1', gear_ratio: '1', friction: 'N*m' }),
    }),
    [PARAMETER_DOMAINS.CONTACT_TRIBOLOGY]: Object.freeze({
        defaultGroup: PARAMETER_GROUPS.THETA,
        fields: Object.freeze(['friction', 'muStatic', 'muDynamic', 'stribeckVel', 'anisotropy', 'adhesionN', 'restitution', 'compliance', 'wearCoeff']),
        units: Object.freeze({ friction: '1', muStatic: '1', muDynamic: '1', stribeckVel: 'm/s', anisotropy: '1', adhesionN: 'N', restitution: '1', compliance: 'm/N', wearCoeff: 'm^2/N' }),
    }),
    [PARAMETER_DOMAINS.STRUCTURAL_ELASTICITY]: Object.freeze({
        defaultGroup: PARAMETER_GROUPS.THETA,
        fields: Object.freeze(['youngsModulus', 'poissonRatio', 'stiffness', 'damping', 'lossFactor', 'modalCoupling', 'bend']),
        units: Object.freeze({ youngsModulus: 'Pa', poissonRatio: '1', stiffness: 'N/m', damping: 'N*s/m', lossFactor: '1', modalCoupling: '1', bend: 'N*m' }),
    }),
    [PARAMETER_DOMAINS.VIBRATION_MODES]: Object.freeze({
        defaultGroup: PARAMETER_GROUPS.THETA,
        fields: Object.freeze(['eigenfreq', 'dampingRatio', 'decayRate', 'modalMass', 'servoVibration']),
        units: Object.freeze({ eigenfreq: 'Hz', dampingRatio: '1', decayRate: '1/s', modalMass: 'kg', servoVibration: 'm/s^2' }),
    }),
    [PARAMETER_DOMAINS.THERMAL]: Object.freeze({
        defaultGroup: PARAMETER_GROUPS.THETA,
        fields: Object.freeze(['heatCapacity', 'thermalCond', 'diffusivity', 'convectionCoeff', 'ambient']),
        units: Object.freeze({ heatCapacity: 'J/K', thermalCond: 'W/(m*K)', diffusivity: 'm^2/s', convectionCoeff: 'W/(m^2*K)', ambient: 'K' }),
    }),
    [PARAMETER_DOMAINS.FLUID]: Object.freeze({
        defaultGroup: PARAMETER_GROUPS.THETA,
        fields: Object.freeze(['resistance', 'viscosity', 'rest_density', 'transferCoeff', 'drag']),
        units: Object.freeze({ resistance: 'Pa*s/m^3', viscosity: 'Pa*s', rest_density: 'kg/m^3', transferCoeff: 'm^3/s', drag: '1/s' }),
    }),
    [PARAMETER_DOMAINS.ELECTRICAL]: Object.freeze({
        defaultGroup: PARAMETER_GROUPS.THETA,
        fields: Object.freeze(['resistance', 'r_ohm', 'capacitance', 'inductance', 'forwardVoltage', 'resistivity', 'conductivity', 'permittivity', 'efficiency', 'idle_w', 'capacity_wh']),
        units: Object.freeze({ resistance: 'Ohm', r_ohm: 'Ohm', capacitance: 'F', inductance: 'H', forwardVoltage: 'V', resistivity: 'Ohm*m', conductivity: 'S/m', permittivity: 'F/m', efficiency: '1', idle_w: 'W', capacity_wh: 'Wh' }),
    }),
    [PARAMETER_DOMAINS.SENSOR_OPTICAL]: Object.freeze({
        defaultGroup: PARAMETER_GROUPS.PSI,
        fields: Object.freeze(['fx', 'fy', 'cx', 'cy', 'fov_deg', 'k1', 'k2', 'exposure', 'extrinsic']),
        units: Object.freeze({ fx: 'px', fy: 'px', cx: 'px', cy: 'px', fov_deg: 'deg', k1: '1', k2: '1', exposure: 's', extrinsic: 'm' }),
    }),
    [PARAMETER_DOMAINS.SENSOR_ACOUSTIC]: Object.freeze({
        defaultGroup: PARAMETER_GROUPS.PSI,
        fields: Object.freeze(['gain', 'selfNoise', 'latency', 'directivity', 'cutoffHz']),
        units: Object.freeze({ gain: '1', selfNoise: 'Pa', latency: 's', directivity: '1', cutoffHz: 'Hz' }),
    }),
    [PARAMETER_DOMAINS.SENSOR_IMU]: Object.freeze({
        defaultGroup: PARAMETER_GROUPS.PSI,
        fields: Object.freeze(['bias', 'accelBias', 'gyroBias', 'scale', 'misalignment', 'noiseDensity']),
        units: Object.freeze({ bias: 'm/s^2', accelBias: 'm/s^2', gyroBias: 'rad/s', scale: '1', misalignment: 'rad', noiseDensity: 'm/s^2/sqrt(Hz)' }),
    }),
});

const PROBLEM_TYPE_SET = new Set(Object.values(PROBLEM_TYPES));
const PROVENANCE_SET = new Set(Object.values(PROVENANCE_KINDS));
const IDENTIFIABILITY_SET = new Set(Object.values(IDENTIFIABILITY_STATUS));
const GROUP_SET = new Set(Object.values(PARAMETER_GROUPS));
const DOMAIN_SET = new Set(Object.values(PARAMETER_DOMAINS));
const PRIOR_TYPE_SET = new Set(['gaussian', 'lognormal', 'uniform', 'truncated_normal']);

const Z_95 = 1.959963984540054;

function isFiniteNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
}

function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Pure structured deep clone for JSON/TypedArray scene data.
 */
export function deepClone(value) {
    if (value === null || typeof value !== 'object') return value;
    if (ArrayBuffer.isView(value)) {
        return new value.constructor(value);
    }
    if (Array.isArray(value)) {
        const out = new Array(value.length);
        for (let i = 0; i < value.length; i++) out[i] = deepClone(value[i]);
        return out;
    }
    const out = {};
    for (const [k, v] of Object.entries(value)) {
        out[k] = deepClone(v);
    }
    return out;
}

function validateBounds(bounds, label) {
    if (!Array.isArray(bounds) || bounds.length !== 2 || !isFiniteNum(bounds[0]) || !isFiniteNum(bounds[1])) {
        throw new Error(`${label}: bounds must be [min, max] of finite numbers`);
    }
    if (bounds[0] > bounds[1]) {
        throw new Error(`${label}: bounds min (${bounds[0]}) exceeds max (${bounds[1]})`);
    }
    return [bounds[0], bounds[1]];
}

function validatePrior(prior, bounds, label) {
    if (prior === null || prior === undefined) {
        return { type: 'uniform', min: bounds[0], max: bounds[1] };
    }
    if (typeof prior !== 'object' || !PRIOR_TYPE_SET.has(prior.type)) {
        throw new Error(`${label}: prior.type must be one of ${[...PRIOR_TYPE_SET].join(', ')}`);
    }
    const type = prior.type;
    if (type === 'uniform') {
        const min = prior.min !== undefined ? prior.min : bounds[0];
        const max = prior.max !== undefined ? prior.max : bounds[1];
        if (!isFiniteNum(min) || !isFiniteNum(max) || min > max) {
            throw new Error(`${label}: uniform prior requires finite min <= max`);
        }
        return { type, min, max };
    }
    if (type === 'gaussian' || type === 'truncated_normal') {
        if (!isFiniteNum(prior.mean) || !isFiniteNum(prior.std) || prior.std <= 0) {
            throw new Error(`${label}: ${type} prior requires finite mean and std > 0`);
        }
        const out = { type, mean: prior.mean, std: prior.std };
        if (type === 'truncated_normal') {
            const min = prior.min !== undefined ? prior.min : bounds[0];
            const max = prior.max !== undefined ? prior.max : bounds[1];
            if (!isFiniteNum(min) || !isFiniteNum(max) || min > max) {
                throw new Error(`${label}: truncated_normal prior requires finite min <= max`);
            }
            out.min = min;
            out.max = max;
        }
        return out;
    }
    // lognormal: mean is positive median/scale (or logMean if specified), std is log-space sigma > 0
    const std = prior.std;
    if (!isFiniteNum(std) || std <= 0) {
        throw new Error(`${label}: lognormal prior requires std > 0 (log-space sigma)`);
    }
    let logMean;
    if (isFiniteNum(prior.logMean)) {
        logMean = prior.logMean;
    } else if (isFiniteNum(prior.mean) && prior.mean > 0) {
        logMean = Math.log(prior.mean);
    } else {
        throw new Error(`${label}: lognormal prior requires positive mean or finite logMean`);
    }
    return {
        type: 'lognormal',
        mean: Math.exp(logMean),
        logMean,
        std,
        min: prior.min !== undefined ? Math.max(0, prior.min) : Math.max(0, bounds[0]),
        max: prior.max !== undefined ? prior.max : bounds[1],
    };
}

// ---------------------------------------------------------------------------
// 2. ParameterSpec
// ---------------------------------------------------------------------------

export class ParameterSpec {
    /**
     * @param {object} config
     */
    constructor({
        id,
        domain,
        path,
        group = null,
        units = '1',
        value = null,
        bounds,
        provenance = null,
        uncertainty = null,
        prior = null,
        identifiabilityStatus = IDENTIFIABILITY_STATUS.UNIDENTIFIED,
        sharedGroup = null,
        instanceDelta = null,
        deltaBounds = null,
        calibrationRunId = null,
        problemTypes = null,
        notes = '',
        clampToBounds = false,
    }) {
        const resolvedPath = path ?? id;
        const resolvedId = id ?? path;
        if (typeof resolvedId !== 'string' || !resolvedId.trim()) {
            throw new Error('ParameterSpec requires a non-empty string id or path');
        }
        if (typeof resolvedPath !== 'string' || !resolvedPath.trim()) {
            throw new Error(`ParameterSpec ${resolvedId}: path must be a non-empty string`);
        }
        if (!DOMAIN_SET.has(domain)) {
            throw new Error(`ParameterSpec ${resolvedId}: invalid domain "${domain}"`);
        }

        const resolvedGroup = group ?? PARAMETER_DOMAIN_CATALOG[domain]?.defaultGroup ?? PARAMETER_GROUPS.THETA;
        if (!GROUP_SET.has(resolvedGroup)) {
            throw new Error(`ParameterSpec ${resolvedId}: invalid group "${resolvedGroup}"`);
        }

        const resolvedBounds = validateBounds(bounds, `ParameterSpec ${resolvedId}`);

        const resolvedProvenance = provenance ?? (value === null || value === undefined
            ? PROVENANCE_KINDS.UNKNOWN
            : PROVENANCE_KINDS.ASSUMED);
        if (!PROVENANCE_SET.has(resolvedProvenance)) {
            throw new Error(`ParameterSpec ${resolvedId}: invalid provenance "${resolvedProvenance}"`);
        }

        if (!IDENTIFIABILITY_SET.has(identifiabilityStatus)) {
            throw new Error(`ParameterSpec ${resolvedId}: invalid identifiabilityStatus "${identifiabilityStatus}"`);
        }

        let resolvedValue = null;
        if (value !== null && value !== undefined) {
            if (!isFiniteNum(value)) {
                throw new Error(`ParameterSpec ${resolvedId}: value must be a finite number or null`);
            }
            if (clampToBounds) {
                resolvedValue = clamp(value, resolvedBounds[0], resolvedBounds[1]);
            } else {
                if (value < resolvedBounds[0] || value > resolvedBounds[1]) {
                    throw new Error(
                        `ParameterSpec ${resolvedId}: value ${value} outside bounds [${resolvedBounds[0]}, ${resolvedBounds[1]}]`
                    );
                }
                resolvedValue = value;
            }
        } else if (resolvedProvenance === PROVENANCE_KINDS.MEASURED) {
            throw new Error(`ParameterSpec ${resolvedId}: provenance "measured" requires a finite numeric value`);
        }

        // Normalize instanceDelta / deltaBounds (supports either number + deltaBounds or { value, bounds })
        let resolvedDelta = null;
        let resolvedDeltaBounds = null;
        if (instanceDelta !== null && instanceDelta !== undefined) {
            if (typeof instanceDelta === 'object') {
                resolvedDeltaBounds = validateBounds(
                    instanceDelta.bounds ?? deltaBounds,
                    `ParameterSpec ${resolvedId} instanceDelta`
                );
                if (!isFiniteNum(instanceDelta.value)) {
                    throw new Error(`ParameterSpec ${resolvedId}: instanceDelta.value must be finite`);
                }
                if (instanceDelta.value < resolvedDeltaBounds[0] || instanceDelta.value > resolvedDeltaBounds[1]) {
                    throw new Error(
                        `ParameterSpec ${resolvedId}: instanceDelta ${instanceDelta.value} outside deltaBounds [${resolvedDeltaBounds[0]}, ${resolvedDeltaBounds[1]}]`
                    );
                }
                resolvedDelta = instanceDelta.value;
            } else {
                if (!isFiniteNum(instanceDelta)) {
                    throw new Error(`ParameterSpec ${resolvedId}: instanceDelta must be finite`);
                }
                resolvedDelta = instanceDelta;
                if (deltaBounds !== null && deltaBounds !== undefined) {
                    resolvedDeltaBounds = validateBounds(deltaBounds, `ParameterSpec ${resolvedId} deltaBounds`);
                    if (resolvedDelta < resolvedDeltaBounds[0] || resolvedDelta > resolvedDeltaBounds[1]) {
                        throw new Error(
                            `ParameterSpec ${resolvedId}: instanceDelta ${resolvedDelta} outside deltaBounds [${resolvedDeltaBounds[0]}, ${resolvedDeltaBounds[1]}]`
                        );
                    }
                }
            }
        } else if (deltaBounds !== null && deltaBounds !== undefined) {
            resolvedDeltaBounds = validateBounds(deltaBounds, `ParameterSpec ${resolvedId} deltaBounds`);
        }

        let resolvedUncertainty = { std: null, credibleInterval: null };
        if (uncertainty && typeof uncertainty === 'object') {
            const std = uncertainty.std !== undefined && uncertainty.std !== null ? Number(uncertainty.std) : null;
            if (std !== null && (!isFiniteNum(std) || std < 0)) {
                throw new Error(`ParameterSpec ${resolvedId}: uncertainty.std must be non-negative`);
            }
            let ci = null;
            if (uncertainty.credibleInterval !== undefined && uncertainty.credibleInterval !== null) {
                ci = validateBounds(uncertainty.credibleInterval, `ParameterSpec ${resolvedId} credibleInterval`);
            }
            resolvedUncertainty = { std, credibleInterval: ci };
        }

        if (problemTypes !== null && problemTypes !== undefined) {
            if (!Array.isArray(problemTypes) || !problemTypes.every(pt => PROBLEM_TYPE_SET.has(pt))) {
                throw new Error(`ParameterSpec ${resolvedId}: problemTypes must contain valid PROBLEM_TYPES`);
            }
        }

        this.id = resolvedId;
        this.domain = domain;
        this.path = resolvedPath;
        this.group = resolvedGroup;
        this.units = String(units || '1');
        this.value = resolvedValue;
        this.bounds = resolvedBounds;
        this.provenance = resolvedProvenance;
        this.uncertainty = resolvedUncertainty;
        this.prior = validatePrior(prior, resolvedBounds, `ParameterSpec ${resolvedId}`);
        this.identifiabilityStatus = identifiabilityStatus;
        this.sharedGroup = sharedGroup ? String(sharedGroup) : null;
        this.instanceDelta = resolvedDelta;
        this.deltaBounds = resolvedDeltaBounds;
        this.calibrationRunId = calibrationRunId ? String(calibrationRunId) : null;
        this.problemTypes = problemTypes ? [...problemTypes] : null;
        this.notes = String(notes || '');
    }

    clamp(v) {
        return clamp(v, this.bounds[0], this.bounds[1]);
    }

    /**
     * Normalized negative log-prior penalty -log p(v) (non-negative, 0 at prior mode/mean).
     */
    priorLogPenalty(v = this.value) {
        if (!isFiniteNum(v)) return Infinity;
        const p = this.prior;
        if (p.type === 'uniform') {
            return (v >= p.min && v <= p.max) ? 0.0 : Infinity;
        }
        if (p.type === 'gaussian') {
            const z = (v - p.mean) / p.std;
            return 0.5 * z * z;
        }
        if (p.type === 'truncated_normal') {
            if (v < p.min || v > p.max) return Infinity;
            const z = (v - p.mean) / p.std;
            return 0.5 * z * z;
        }
        if (p.type === 'lognormal') {
            if (v <= 0) return Infinity;
            const mu = p.logMean;
            const s = p.std;
            const lv = Math.log(v);
            // Exact -log p(v) shifted so minimum at mode v* = exp(mu - s^2) equals 0:
            // f(v) = (ln(v) - mu)^2 / (2 s^2) + ln(v) - (mu - 0.5 s^2)
            const diff = lv - mu;
            const val = (diff * diff) / (2 * s * s) + lv - (mu - 0.5 * s * s);
            return val < 0 && val > -1e-12 ? 0 : val;
        }
        return 0.0;
    }

    /**
     * Gaussian/Laplace prior precision 1 / std^2 (0 for uniform priors).
     */
    priorPrecision(v = this.value) {
        const p = this.prior;
        if (p.type === 'gaussian' || p.type === 'truncated_normal') {
            return 1.0 / (p.std * p.std);
        }
        if (p.type === 'lognormal' && isFiniteNum(v) && v > 0) {
            return 1.0 / (p.std * p.std * v * v);
        }
        return 0.0;
    }

    toJSON() {
        return {
            id: this.id,
            domain: this.domain,
            path: this.path,
            group: this.group,
            units: this.units,
            value: this.value,
            bounds: [...this.bounds],
            provenance: this.provenance,
            uncertainty: {
                std: this.uncertainty.std,
                credibleInterval: this.uncertainty.credibleInterval ? [...this.uncertainty.credibleInterval] : null,
            },
            prior: { ...this.prior },
            identifiabilityStatus: this.identifiabilityStatus,
            sharedGroup: this.sharedGroup,
            instanceDelta: this.instanceDelta,
            deltaBounds: this.deltaBounds ? [...this.deltaBounds] : null,
            calibrationRunId: this.calibrationRunId,
            problemTypes: this.problemTypes ? [...this.problemTypes] : null,
            notes: this.notes,
        };
    }

    static fromJSON(obj) {
        return new ParameterSpec(obj);
    }
}

// ---------------------------------------------------------------------------
// 3. PhysicalParameterRegistry
// ---------------------------------------------------------------------------

export class PhysicalParameterRegistry {
    constructor(specs = []) {
        this._specs = new Map();
        this._posteriorHistory = [];
        for (const s of specs) {
            this.register(s);
        }
    }

    register(specOrConfig) {
        const spec = specOrConfig instanceof ParameterSpec ? specOrConfig : new ParameterSpec(specOrConfig);
        if (this._specs.has(spec.id)) {
            throw new Error(`Parameter "${spec.id}" is already registered`);
        }
        this._specs.set(spec.id, spec);
        return spec;
    }

    has(id) {
        return this._specs.has(id);
    }

    get(id) {
        const spec = this._specs.get(id);
        if (!spec) throw new Error(`Unknown parameter "${id}"`);
        return spec;
    }

    ids(filter = null) {
        const out = [];
        for (const spec of this._specs.values()) {
            if (!filter || filter(spec)) out.push(spec.id);
        }
        return out;
    }

    list(filter = null) {
        const out = [];
        for (const spec of this._specs.values()) {
            if (!filter || filter(spec)) out.push(spec);
        }
        return out;
    }

    get size() {
        return this._specs.size;
    }

    /**
     * Resolve effective numeric value for a parameter, combining sharedGroup + instanceDelta
     * and optional overrides from thetaMap.
     */
    resolveValue(id, thetaMap = null) {
        const spec = this.get(id);
        const hasDirectOverride = thetaMap !== null && thetaMap !== undefined && Object.prototype.hasOwnProperty.call(thetaMap, id);

        if (spec.sharedGroup && this._specs.has(spec.sharedGroup)) {
            const groupSpec = this.get(spec.sharedGroup);
            const groupVal = (thetaMap && Object.prototype.hasOwnProperty.call(thetaMap, spec.sharedGroup))
                ? thetaMap[spec.sharedGroup]
                : groupSpec.value;

            if (hasDirectOverride) {
                return spec.clamp(thetaMap[id]);
            }

            const deltaKey = `${id}.delta`;
            let delta = spec.instanceDelta ?? 0;
            if (thetaMap && Object.prototype.hasOwnProperty.call(thetaMap, deltaKey)) {
                delta = thetaMap[deltaKey];
            }
            if (spec.deltaBounds) {
                delta = clamp(delta, spec.deltaBounds[0], spec.deltaBounds[1]);
            }
            if (isFiniteNum(groupVal)) {
                return spec.clamp(groupVal + delta);
            }
        }

        if (hasDirectOverride) {
            return spec.clamp(thetaMap[id]);
        }

        if (isFiniteNum(spec.value)) {
            return spec.value;
        }
        // Fallback for unknown parameters: prior mean or midpoint of bounds if needed only via explicit helper;
        // resolveValue returns null when truly unknown so callers never silently mistake unknown for known.
        return null;
    }

    /**
     * Resolve all registered parameters into a plain { [id]: value } map (skipping null unknowns unless fallback specified).
     */
    resolveAll(thetaMap = null, { includeUnknowns = false } = {}) {
        const out = {};
        for (const id of this._specs.keys()) {
            const v = this.resolveValue(id, thetaMap);
            if (v !== null || includeUnknowns) {
                out[id] = v;
            }
        }
        return out;
    }

    /**
     * Update a parameter value while strictly guarding provenance integrity.
     * NEVER silently turns 'unknown' into 'measured'.
     */
    setValue(id, value, { provenance = null, allowMeasuredUpgrade = false, measurementSource = null, clampToBounds = false } = {}) {
        const spec = this.get(id);
        if (!isFiniteNum(value)) {
            throw new Error(`setValue(${id}): value must be a finite number`);
        }
        const nextVal = clampToBounds ? spec.clamp(value) : value;
        if (nextVal < spec.bounds[0] || nextVal > spec.bounds[1]) {
            throw new Error(`setValue(${id}): value ${nextVal} outside bounds [${spec.bounds[0]}, ${spec.bounds[1]}]`);
        }

        if (provenance !== null) {
            if (!PROVENANCE_SET.has(provenance)) {
                throw new Error(`setValue(${id}): invalid provenance "${provenance}"`);
            }
            if (
                spec.provenance === PROVENANCE_KINDS.UNKNOWN &&
                provenance === PROVENANCE_KINDS.MEASURED &&
                !(allowMeasuredUpgrade && measurementSource)
            ) {
                throw new Error(
                    `Provenance guard violation for "${id}": cannot silently upgrade "unknown" parameter to "measured" without explicit allowMeasuredUpgrade and measurementSource`
                );
            }
            spec.provenance = provenance;
        } else if (spec.provenance === PROVENANCE_KINDS.UNKNOWN) {
            // Keep provenance honest: assigning a numeric guess without explicit provenance stays 'assumed' or 'unknown' — NEVER 'measured'
            spec.provenance = PROVENANCE_KINDS.ASSUMED;
        }

        spec.value = nextVal;
        return spec;
    }

    /**
     * Set per-instance delta relative to its sharedGroup, strictly respecting deltaBounds.
     */
    setInstanceDelta(id, delta) {
        const spec = this.get(id);
        if (!spec.sharedGroup) {
            throw new Error(`Parameter "${id}" does not belong to a sharedGroup`);
        }
        if (!isFiniteNum(delta)) {
            throw new Error(`setInstanceDelta(${id}): delta must be finite`);
        }
        if (spec.deltaBounds && (delta < spec.deltaBounds[0] || delta > spec.deltaBounds[1])) {
            throw new Error(
                `setInstanceDelta(${id}): delta ${delta} outside deltaBounds [${spec.deltaBounds[0]}, ${spec.deltaBounds[1]}]`
            );
        }
        spec.instanceDelta = delta;
        if (this._specs.has(spec.sharedGroup)) {
            const gVal = this.get(spec.sharedGroup).value;
            if (isFiniteNum(gVal)) {
                spec.value = spec.clamp(gVal + delta);
            }
        }
        return spec;
    }

    /**
     * Update a shared group's value and propagate to all member instances (respecting each instanceDelta).
     */
    setSharedGroupValue(groupId, value, options = {}) {
        const groupSpec = this.setValue(groupId, value, options);
        for (const spec of this._specs.values()) {
            if (spec.sharedGroup === groupId) {
                const delta = spec.instanceDelta ?? 0;
                spec.value = spec.clamp(groupSpec.value + delta);
            }
        }
        return groupSpec;
    }

    /**
     * Audit unknown, unidentified, or degenerate parameters so silent assumptions are surfaced explicitly.
     */
    auditUnknownParameters() {
        const unknownIds = [];
        const unidentifiedIds = [];
        const degenerateIds = [];
        const byDomain = {};
        const byGroup = {};
        const warnings = [];

        for (const spec of this._specs.values()) {
            const isUnknown = spec.provenance === PROVENANCE_KINDS.UNKNOWN || spec.value === null;
            if (isUnknown) {
                unknownIds.push(spec.id);
                byDomain[spec.domain] = (byDomain[spec.domain] ?? 0) + 1;
                byGroup[spec.group] = (byGroup[spec.group] ?? 0) + 1;
                warnings.push(`Parameter "${spec.id}" (${spec.domain}) has provenance "${spec.provenance}" and requires identification or measurement.`);
            }
            if (spec.identifiabilityStatus === IDENTIFIABILITY_STATUS.UNIDENTIFIED) {
                unidentifiedIds.push(spec.id);
            } else if (spec.identifiabilityStatus === IDENTIFIABILITY_STATUS.DEGENERATE) {
                degenerateIds.push(spec.id);
                warnings.push(`Parameter "${spec.id}" is practically degenerate; additional excitation or sensing is required.`);
            }
        }

        return {
            count: unknownIds.length,
            hasUnknowns: unknownIds.length > 0,
            ids: unknownIds,
            specs: unknownIds.map(id => this.get(id)),
            unidentifiedIds,
            degenerateIds,
            byDomain,
            byGroup,
            warnings,
        };
    }

    /**
     * Compute total normalized negative log-prior regularization -log p(theta).
     *
     * @param {Record<string, number>|null} thetaMap - Parameter values map (or null to use current registry values)
     * @param {string[]|null} [ids] - Subset of parameter IDs to evaluate (defaults to keys in thetaMap or all)
     * @returns {number}
     */
    priorLogPenalty(thetaMap = null, ids = null) {
        const targetIds = ids ?? (thetaMap ? Object.keys(thetaMap).filter(k => this._specs.has(k)) : this.ids());
        let total = 0.0;
        for (const id of targetIds) {
            const spec = this.get(id);
            const v = this.resolveValue(id, thetaMap);
            if (!isFiniteNum(v)) continue;
            const pen = spec.priorLogPenalty(v);
            if (!Number.isFinite(pen)) return Infinity;
            total += pen;
        }
        return total;
    }

    /**
     * Detailed per-parameter breakdown of prior regularization penalties.
     */
    priorLogPenaltyBreakdown(thetaMap = null, ids = null) {
        const targetIds = ids ?? (thetaMap ? Object.keys(thetaMap).filter(k => this._specs.has(k)) : this.ids());
        const perParameter = {};
        let total = 0.0;
        for (const id of targetIds) {
            const spec = this.get(id);
            const v = this.resolveValue(id, thetaMap);
            const pen = isFiniteNum(v) ? spec.priorLogPenalty(v) : Infinity;
            perParameter[id] = pen;
            total += pen;
        }
        return { total, perParameter, finite: Number.isFinite(total) };
    }

    /**
     * Pack parameter values for ordered `ids` into a numeric vector.
     * For unknown parameters with null value, initializes to prior mean or midpoint of bounds.
     */
    packVector(ids = this.ids(), thetaMap = null) {
        return ids.map(id => {
            const spec = this.get(id);
            const v = this.resolveValue(id, thetaMap);
            if (isFiniteNum(v)) return v;
            if (isFiniteNum(spec.prior?.mean)) return spec.clamp(spec.prior.mean);
            return 0.5 * (spec.bounds[0] + spec.bounds[1]);
        });
    }

    /**
     * Unpack numeric vector into a { [id]: value } map, optionally clamping to parameter bounds.
     */
    unpackVector(vec, ids = this.ids(), { clampToBounds = true } = {}) {
        if (!Array.isArray(vec) && !ArrayBuffer.isView(vec)) {
            throw new Error('unpackVector expects an array or TypedArray');
        }
        if (vec.length !== ids.length) {
            throw new Error(`unpackVector length mismatch: got ${vec.length}, expected ${ids.length}`);
        }
        const out = {};
        for (let i = 0; i < ids.length; i++) {
            const spec = this.get(ids[i]);
            const raw = Number(vec[i]);
            if (!isFiniteNum(raw)) {
                throw new Error(`unpackVector(${ids[i]}): non-finite value ${vec[i]}`);
            }
            out[ids[i]] = clampToBounds ? spec.clamp(raw) : raw;
        }
        return out;
    }

    /**
     * Return N x 2 bounds matrix [[min_0, max_0], ..., [min_{N-1}, max_{N-1}]].
     */
    boundsMatrix(ids = this.ids()) {
        return ids.map(id => {
            const spec = this.get(id);
            return [spec.bounds[0], spec.bounds[1]];
        });
    }

    /**
     * Return { lower, upper } vectors for ordered `ids`.
     */
    boundsVectors(ids = this.ids()) {
        const lower = new Array(ids.length);
        const upper = new Array(ids.length);
        for (let i = 0; i < ids.length; i++) {
            const spec = this.get(ids[i]);
            lower[i] = spec.bounds[0];
            upper[i] = spec.bounds[1];
        }
        return { lower, upper };
    }

    /**
     * Return diagonal prior precisions for ordered `ids`.
     */
    priorPrecisions(ids = this.ids(), thetaMap = null) {
        return ids.map(id => {
            const spec = this.get(id);
            const v = this.resolveValue(id, thetaMap) ?? spec.prior?.mean ?? 0.5 * (spec.bounds[0] + spec.bounds[1]);
            return spec.priorPrecision(v);
        });
    }

    /**
     * Update posterior estimates, uncertainties, credible intervals, and identifiability statuses.
     * Strictly forbids setting provenance to 'measured' from inference.
     */
    updatePosterior({
        ids = null,
        mean,
        covariance = null,
        identifiability = null,
        provenance = PROVENANCE_KINDS.INFERRED,
        calibrationRunId = null,
        credibleIntervals = null,
    }) {
        if (provenance === PROVENANCE_KINDS.MEASURED) {
            throw new Error('updatePosterior cannot assign provenance "measured"; inferred parameters must use "inferred"');
        }
        if (!PROVENANCE_SET.has(provenance)) {
            throw new Error(`updatePosterior: invalid provenance "${provenance}"`);
        }

        let targetIds;
        let meanVec;
        if (Array.isArray(mean) || ArrayBuffer.isView(mean)) {
            targetIds = ids ?? this.ids();
            if (mean.length !== targetIds.length) {
                throw new Error(`updatePosterior: mean length (${mean.length}) !== ids length (${targetIds.length})`);
            }
            meanVec = Array.from(mean);
        } else if (mean && typeof mean === 'object') {
            targetIds = ids ?? Object.keys(mean);
            meanVec = targetIds.map(id => mean[id]);
        } else {
            throw new Error('updatePosterior requires mean as an array or { [id]: number } object');
        }

        const updated = {};
        for (let i = 0; i < targetIds.length; i++) {
            const id = targetIds[i];
            const spec = this.get(id);
            const val = spec.clamp(Number(meanVec[i]));
            let std = spec.uncertainty.std;
            if (Array.isArray(covariance) && Array.isArray(covariance[i]) && isFiniteNum(covariance[i][i])) {
                std = Math.sqrt(Math.max(0, covariance[i][i]));
            }
            let ci = spec.uncertainty.credibleInterval;
            if (credibleIntervals && credibleIntervals[id]) {
                ci = validateBounds(credibleIntervals[id], `credibleInterval ${id}`);
            } else if (Array.isArray(credibleIntervals) && Array.isArray(credibleIntervals[i])) {
                ci = validateBounds(credibleIntervals[i], `credibleInterval ${id}`);
            } else if (isFiniteNum(std)) {
                ci = [
                    spec.clamp(val - Z_95 * std),
                    spec.clamp(val + Z_95 * std),
                ];
            }

            let status = spec.identifiabilityStatus;
            if (identifiability) {
                const candidate = identifiability.perParameter?.[id]?.status
                    ?? identifiability.statusByParam?.[id]
                    ?? identifiability[id];
                if (candidate && IDENTIFIABILITY_SET.has(candidate)) {
                    status = candidate;
                }
            }

            spec.value = val;
            spec.provenance = provenance;
            spec.uncertainty = { std, credibleInterval: ci };
            spec.identifiabilityStatus = status;
            if (calibrationRunId) spec.calibrationRunId = String(calibrationRunId);

            // If this parameter is a sharedGroup, propagate to member instances
            for (const member of this._specs.values()) {
                if (member.sharedGroup === id) {
                    const delta = member.instanceDelta ?? 0;
                    member.value = member.clamp(val + delta);
                    if (member.provenance === PROVENANCE_KINDS.UNKNOWN) {
                        member.provenance = provenance;
                    }
                }
            }
            updated[id] = spec.toJSON();
        }

        this._posteriorHistory.push({
            calibrationRunId: calibrationRunId ? String(calibrationRunId) : null,
            ids: [...targetIds],
            mean: [...meanVec],
            covariance: covariance ? covariance.map(r => [...r]) : null,
            provenance,
        });

        return updated;
    }

    get posteriorHistory() {
        return deepClone(this._posteriorHistory);
    }

    toJSON() {
        return {
            version: 1,
            parameters: [...this._specs.values()].map(s => s.toJSON()),
            posteriorHistory: deepClone(this._posteriorHistory),
        };
    }

    static fromJSON(snapshot) {
        if (!snapshot || typeof snapshot !== 'object' || !Array.isArray(snapshot.parameters)) {
            throw new Error('PhysicalParameterRegistry.fromJSON requires { parameters: [...] }');
        }
        const reg = new PhysicalParameterRegistry(snapshot.parameters.map(p => ParameterSpec.fromJSON(p)));
        if (Array.isArray(snapshot.posteriorHistory)) {
            reg._posteriorHistory = deepClone(snapshot.posteriorHistory);
        }
        return reg;
    }
}

// ---------------------------------------------------------------------------
// 4. Scene Parameter Extraction & Pure Scene Application
// ---------------------------------------------------------------------------

function defaultBoundsFor(key, value) {
    const absV = Math.abs(value);
    if (key === 'restitution' || key === 'efficiency' || key === 'lossFactor') {
        return [0, 1];
    }
    if (key === 'poissonRatio') {
        return [0, 0.499];
    }
    if (key === 'friction' || key === 'muStatic' || key === 'muDynamic') {
        return [0, Math.max(2.0, value * 3)];
    }
    if (
        key === 'mass' || key === 'density' || key === 'youngsModulus' ||
        key === 'stiffness' || key === 'kp' || key === 'kd' || key === 'damping' ||
        key === 'max' || key === 'max_speed' || key === 'r_ohm' || key === 'diffusivity' ||
        key === 'viscosity' || key === 'hx' || key === 'hy' || key === 'hz' || key === 'r' || key === 'half' ||
        key === 'stribeckVel' || key === 'thermalCond' || key === 'resistivity' || key === 'rest_density'
    ) {
        const hi = Math.max(value * 5, value + 1, 1e-3);
        const lo = value > 0 ? Math.min(value * 0.05, value * 0.5) : 0;
        return [Math.max(0, lo), hi];
    }
    if (key === 'fov_deg') {
        return [5, 175];
    }
    const span = Math.max(1.0, absV * 2.0);
    return [value - span, value + span];
}

/**
 * Extract structured physical parameters from a CommandAGI scene object into a PhysicalParameterRegistry.
 * Never mutates the input scene.
 *
 * @param {object} scene
 * @param {object} [options]
 * @param {string} [options.defaultProvenance='assumed']
 * @returns {PhysicalParameterRegistry}
 */
export function extractParametersFromScene(scene, { defaultProvenance = PROVENANCE_KINDS.ASSUMED } = {}) {
    if (!scene || typeof scene !== 'object') {
        throw new Error('extractParametersFromScene expects a scene object');
    }
    const registry = new PhysicalParameterRegistry();

    const add = (path, value, domain, units, extra = {}) => {
        if (!isFiniteNum(value)) return;
        const leaf = path.split('.').pop();
        const bounds = extra.bounds ?? defaultBoundsFor(leaf, value);
        const clampedLo = Math.min(bounds[0], value);
        const clampedHi = Math.max(bounds[1], value);
        registry.register({
            id: path,
            path,
            domain,
            group: extra.group ?? PARAMETER_DOMAIN_CATALOG[domain]?.defaultGroup ?? PARAMETER_GROUPS.THETA,
            units,
            value,
            bounds: [clampedLo, clampedHi],
            provenance: extra.provenance ?? defaultProvenance,
            sharedGroup: extra.sharedGroup ?? null,
            prior: extra.prior ?? { type: 'uniform', min: clampedLo, max: clampedHi },
        });
    };

    // 1. Named scene parameters
    if (scene.parameters && typeof scene.parameters === 'object') {
        for (const [name, p] of Object.entries(scene.parameters)) {
            if (!p || !isFiniteNum(p.value)) continue;
            const lo = isFiniteNum(p.min) ? p.min : defaultBoundsFor(name, p.value)[0];
            const hi = isFiniteNum(p.max) ? p.max : defaultBoundsFor(name, p.value)[1];
            add(`parameters.${name}`, p.value, PARAMETER_DOMAINS.STRUCTURAL_ELASTICITY, p.unit ?? '1', {
                bounds: [Math.min(lo, p.value), Math.max(hi, p.value)],
            });
        }
    }

    // 2. Materials table (shared group definitions)
    if (scene.materials && typeof scene.materials === 'object') {
        const matFields = [
            ['density', PARAMETER_DOMAINS.MASS_INERTIA, 'kg/m^3'],
            ['youngsModulus', PARAMETER_DOMAINS.STRUCTURAL_ELASTICITY, 'Pa'],
            ['poissonRatio', PARAMETER_DOMAINS.STRUCTURAL_ELASTICITY, '1'],
            ['muStatic', PARAMETER_DOMAINS.CONTACT_TRIBOLOGY, '1'],
            ['muDynamic', PARAMETER_DOMAINS.CONTACT_TRIBOLOGY, '1'],
            ['stribeckVel', PARAMETER_DOMAINS.CONTACT_TRIBOLOGY, 'm/s'],
            ['adhesionN', PARAMETER_DOMAINS.CONTACT_TRIBOLOGY, 'N'],
            ['restitution', PARAMETER_DOMAINS.CONTACT_TRIBOLOGY, '1'],
            ['lossFactor', PARAMETER_DOMAINS.STRUCTURAL_ELASTICITY, '1'],
            ['thermalCond', PARAMETER_DOMAINS.THERMAL, 'W/(m*K)'],
            ['resistivity', PARAMETER_DOMAINS.ELECTRICAL, 'Ohm*m'],
            ['wearCoeff', PARAMETER_DOMAINS.CONTACT_TRIBOLOGY, 'm^2/N'],
        ];
        for (const [matId, mat] of Object.entries(scene.materials)) {
            if (!mat || typeof mat !== 'object') continue;
            for (const [field, domain, unit] of matFields) {
                if (isFiniteNum(mat[field])) {
                    add(`materials.${matId}.${field}`, mat[field], domain, unit);
                }
            }
        }
    }

    // 3. Bodies (sim.js schema)
    for (const b of scene.bodies ?? []) {
        if (!b || typeof b !== 'object' || !b.id) continue;
        const pfx = `bodies.${b.id}`;
        if (isFiniteNum(b.mass)) add(`${pfx}.mass`, b.mass, PARAMETER_DOMAINS.MASS_INERTIA, 'kg');
        if (isFiniteNum(b.density)) add(`${pfx}.density`, b.density, PARAMETER_DOMAINS.MASS_INERTIA, 'kg/m^3');
        if (isFiniteNum(b.friction)) add(`${pfx}.friction`, b.friction, PARAMETER_DOMAINS.CONTACT_TRIBOLOGY, '1');
        if (isFiniteNum(b.restitution)) add(`${pfx}.restitution`, b.restitution, PARAMETER_DOMAINS.CONTACT_TRIBOLOGY, '1');
        if (isFiniteNum(b.linear_damping)) add(`${pfx}.linear_damping`, b.linear_damping, PARAMETER_DOMAINS.CONTACT_TRIBOLOGY, '1/s');
        if (isFiniteNum(b.angular_damping)) add(`${pfx}.angular_damping`, b.angular_damping, PARAMETER_DOMAINS.CONTACT_TRIBOLOGY, '1/s');
        if (b.inertia && typeof b.inertia === 'object') {
            if (Array.isArray(b.inertia.com)) {
                b.inertia.com.forEach((v, i) => add(`${pfx}.inertia.com.${i}`, v, PARAMETER_DOMAINS.MASS_INERTIA, 'm'));
            }
            if (Array.isArray(b.inertia.principal)) {
                b.inertia.principal.forEach((v, i) => add(`${pfx}.inertia.principal.${i}`, v, PARAMETER_DOMAINS.MASS_INERTIA, 'kg*m^2'));
            }
        }
        if (b.shape && typeof b.shape === 'object') {
            for (const dim of ['hx', 'hy', 'hz', 'r', 'half']) {
                if (isFiniteNum(b.shape[dim])) {
                    add(`${pfx}.shape.${dim}`, b.shape[dim], PARAMETER_DOMAINS.GEOMETRY_TOLERANCE, 'm');
                }
            }
        }
        if (Array.isArray(b.at)) {
            b.at.forEach((v, i) => add(`${pfx}.at.${i}`, v, PARAMETER_DOMAINS.MASS_INERTIA, 'm', { group: PARAMETER_GROUPS.X0 }));
        }
        if (Array.isArray(b.vel)) {
            b.vel.forEach((v, i) => add(`${pfx}.vel.${i}`, v, PARAMETER_DOMAINS.MASS_INERTIA, 'm/s', { group: PARAMETER_GROUPS.X0 }));
        }
    }

    // 4. Constraints (joints, motors, springs)
    for (const c of scene.constraints ?? []) {
        if (!c || typeof c !== 'object' || !c.id) continue;
        const pfx = `constraints.${c.id}`;
        if (Array.isArray(c.limits)) {
            c.limits.forEach((v, i) => add(`${pfx}.limits.${i}`, v, PARAMETER_DOMAINS.JOINT_KINEMATICS, c.type === 'prismatic' ? 'm' : 'rad'));
        }
        if (isFiniteNum(c.pitch)) add(`${pfx}.pitch`, c.pitch, PARAMETER_DOMAINS.JOINT_KINEMATICS, 'm/turn');
        if (isFiniteNum(c.efficiency)) add(`${pfx}.efficiency`, c.efficiency, PARAMETER_DOMAINS.ACTUATOR_DYNAMICS, '1');
        if (c.spring && typeof c.spring === 'object') {
            if (isFiniteNum(c.spring.rest)) add(`${pfx}.spring.rest`, c.spring.rest, PARAMETER_DOMAINS.STRUCTURAL_ELASTICITY, 'm');
            if (isFiniteNum(c.spring.stiffness)) add(`${pfx}.spring.stiffness`, c.spring.stiffness, PARAMETER_DOMAINS.STRUCTURAL_ELASTICITY, 'N/m');
            if (isFiniteNum(c.spring.damping)) add(`${pfx}.spring.damping`, c.spring.damping, PARAMETER_DOMAINS.STRUCTURAL_ELASTICITY, 'N*s/m');
        }
        if (c.motor && typeof c.motor === 'object') {
            if (isFiniteNum(c.motor.stiffness)) add(`${pfx}.motor.stiffness`, c.motor.stiffness, PARAMETER_DOMAINS.ACTUATOR_DYNAMICS, 'N*m/rad');
            if (isFiniteNum(c.motor.damping)) add(`${pfx}.motor.damping`, c.motor.damping, PARAMETER_DOMAINS.ACTUATOR_DYNAMICS, 'N*m*s/rad');
            if (isFiniteNum(c.motor.max)) add(`${pfx}.motor.max`, c.motor.max, PARAMETER_DOMAINS.ACTUATOR_DYNAMICS, 'N*m');
            if (isFiniteNum(c.motor.max_speed)) add(`${pfx}.motor.max_speed`, c.motor.max_speed, PARAMETER_DOMAINS.ACTUATOR_DYNAMICS, 'rad/s');
            if (isFiniteNum(c.motor.friction)) add(`${pfx}.motor.friction`, c.motor.friction, PARAMETER_DOMAINS.ACTUATOR_DYNAMICS, 'N*m');
            if (c.motor.pd && typeof c.motor.pd === 'object') {
                if (isFiniteNum(c.motor.pd.kp)) add(`${pfx}.motor.pd.kp`, c.motor.pd.kp, PARAMETER_DOMAINS.ACTUATOR_DYNAMICS, 'N*m/rad');
                if (isFiniteNum(c.motor.pd.kd)) add(`${pfx}.motor.pd.kd`, c.motor.pd.kd, PARAMETER_DOMAINS.ACTUATOR_DYNAMICS, 'N*m*s/rad');
            }
        }
    }

    // 5. Contact pairs
    for (const ct of scene.contacts ?? []) {
        if (!ct || typeof ct !== 'object' || !ct.id) continue;
        if (isFiniteNum(ct.friction)) add(`contacts.${ct.id}.friction`, ct.friction, PARAMETER_DOMAINS.CONTACT_TRIBOLOGY, '1');
        if (isFiniteNum(ct.restitution)) add(`contacts.${ct.id}.restitution`, ct.restitution, PARAMETER_DOMAINS.CONTACT_TRIBOLOGY, '1');
    }

    // 6. Robots
    for (const r of scene.robots ?? []) {
        if (!r || typeof r !== 'object' || !r.id) continue;
        const pfx = `robots.${r.id}`;
        if (r.load && isFiniteNum(r.load.mass)) {
            add(`${pfx}.load.mass`, r.load.mass, PARAMETER_DOMAINS.MASS_INERTIA, 'kg');
        }
        if (r.joints && typeof r.joints === 'object') {
            const entries = Array.isArray(r.joints) ? r.joints.map((v, i) => [String(i), v]) : Object.entries(r.joints);
            for (const [jk, jv] of entries) {
                if (isFiniteNum(jv)) {
                    add(`${pfx}.joints.${jk}`, jv, PARAMETER_DOMAINS.JOINT_KINEMATICS, 'rad', { group: PARAMETER_GROUPS.X0 });
                } else if (jv && typeof jv === 'object') {
                    for (const [fk, fv] of Object.entries(jv)) {
                        if (isFiniteNum(fv)) {
                            const unit = PARAMETER_DOMAIN_CATALOG[PARAMETER_DOMAINS.ACTUATOR_DYNAMICS].units[fk] ?? '1';
                            add(`${pfx}.joints.${jk}.${fk}`, fv, PARAMETER_DOMAINS.ACTUATOR_DYNAMICS, unit);
                        }
                    }
                }
            }
        }
    }

    // 7. Grids (thermal / fluid / EM)
    for (const g of scene.grids ?? []) {
        if (!g || typeof g !== 'object' || !g.id) continue;
        const pfx = `grids.${g.id}`;
        if (isFiniteNum(g.diffusivity)) add(`${pfx}.diffusivity`, g.diffusivity, PARAMETER_DOMAINS.THERMAL, 'm^2/s');
        if (isFiniteNum(g.viscosity)) add(`${pfx}.viscosity`, g.viscosity, PARAMETER_DOMAINS.FLUID, 'Pa*s');
        if (isFiniteNum(g.conductivity)) add(`${pfx}.conductivity`, g.conductivity, PARAMETER_DOMAINS.ELECTRICAL, 'S/m');
        if (isFiniteNum(g.permittivity)) add(`${pfx}.permittivity`, g.permittivity, PARAMETER_DOMAINS.ELECTRICAL, 'F/m');
        if (isFiniteNum(g.damping)) add(`${pfx}.damping`, g.damping, PARAMETER_DOMAINS.VIBRATION_MODES, '1/s');
    }

    // 8. Batteries (electrical)
    for (const bat of scene.batteries ?? []) {
        if (!bat || typeof bat !== 'object' || !bat.id) continue;
        const pfx = `batteries.${bat.id}`;
        if (isFiniteNum(bat.r_ohm)) add(`${pfx}.r_ohm`, bat.r_ohm, PARAMETER_DOMAINS.ELECTRICAL, 'Ohm');
        if (isFiniteNum(bat.efficiency)) add(`${pfx}.efficiency`, bat.efficiency, PARAMETER_DOMAINS.ELECTRICAL, '1');
        if (isFiniteNum(bat.idle_w)) add(`${pfx}.idle_w`, bat.idle_w, PARAMETER_DOMAINS.ELECTRICAL, 'W');
        if (isFiniteNum(bat.capacity_wh)) add(`${pfx}.capacity_wh`, bat.capacity_wh, PARAMETER_DOMAINS.ELECTRICAL, 'Wh');
    }

    // 9. Cameras & Sensors (psi)
    for (const cam of scene.cameras ?? []) {
        if (!cam || typeof cam !== 'object' || !cam.id) continue;
        if (isFiniteNum(cam.fov_deg)) {
            add(`cameras.${cam.id}.fov_deg`, cam.fov_deg, PARAMETER_DOMAINS.SENSOR_OPTICAL, 'deg', { group: PARAMETER_GROUPS.PSI });
        }
    }
    if (scene.sensors && typeof scene.sensors === 'object') {
        const list = Array.isArray(scene.sensors)
            ? scene.sensors.map((s, i) => [s?.id ?? String(i), s])
            : Object.entries(scene.sensors);
        for (const [sid, s] of list) {
            if (!s || typeof s !== 'object') continue;
            const domain = s.kind === 'imu'
                ? PARAMETER_DOMAINS.SENSOR_IMU
                : s.kind === 'acoustic' || s.kind === 'microphone'
                    ? PARAMETER_DOMAINS.SENSOR_ACOUSTIC
                    : PARAMETER_DOMAINS.SENSOR_OPTICAL;
            for (const [fk, fv] of Object.entries(s)) {
                if (isFiniteNum(fv)) {
                    const unit = PARAMETER_DOMAIN_CATALOG[domain]?.units?.[fk] ?? '1';
                    add(`sensors.${sid}.${fk}`, fv, domain, unit, { group: PARAMETER_GROUPS.PSI });
                } else if (Array.isArray(fv) && fv.every(isFiniteNum)) {
                    const unit = PARAMETER_DOMAIN_CATALOG[domain]?.units?.[fk] ?? '1';
                    fv.forEach((val, idx) => add(`sensors.${sid}.${fk}.${idx}`, val, domain, unit, { group: PARAMETER_GROUPS.PSI }));
                }
            }
        }
    }

    return registry;
}

function setByPath(root, path, value) {
    const parts = String(path).split('.');
    let curr = root;

    for (let i = 0; i < parts.length - 1; i++) {
        const seg = parts[i];
        const nextSeg = parts[i + 1];

        if (Array.isArray(curr)) {
            const byId = curr.find(item => item && typeof item === 'object' && item.id === seg);
            if (byId) {
                curr = byId;
                continue;
            }
            const idx = Number(seg);
            if (Number.isInteger(idx) && idx >= 0 && idx < curr.length) {
                curr = curr[idx];
                continue;
            }
            throw new Error(`applyParametersToScene: cannot resolve "${seg}" in array along path "${path}"`);
        }

        if (curr === null || typeof curr !== 'object') {
            throw new Error(`applyParametersToScene: non-object encountered at "${seg}" along path "${path}"`);
        }

        if (!(seg in curr) || curr[seg] === undefined || curr[seg] === null) {
            curr[seg] = /^\d+$/.test(nextSeg) ? [] : {};
        }
        curr = curr[seg];
    }

    const leaf = parts[parts.length - 1];
    if (Array.isArray(curr)) {
        const idx = Number(leaf);
        if (!Number.isInteger(idx) || idx < 0) {
            throw new Error(`applyParametersToScene: invalid array index "${leaf}" along path "${path}"`);
        }
        curr[idx] = value;
        return;
    }

    // Handle sim.js `parameters.<name>` object format `{ value, min, max, ... }`
    if (parts.length === 2 && parts[0] === 'parameters' && curr[leaf] && typeof curr[leaf] === 'object' && 'value' in curr[leaf]) {
        curr[leaf].value = value;
        return;
    }

    curr[leaf] = value;
}

/**
 * PURE deep-cloned scene parameterization: returns a brand-new scene object with
 * parameters from `thetaMap` applied. NEVER mutates `scene`.
 *
 * Supports:
 *  - plain `{ [pathOrId]: number }` map
 *  - optional `registry` (`PhysicalParameterRegistry`) to map parameter IDs -> scene paths
 *    and resolve sharedGroup + instanceDelta semantics & bounds.
 *
 * @param {object} scene
 * @param {Record<string, number>|PhysicalParameterRegistry} thetaMap
 * @param {PhysicalParameterRegistry|null} [registry]
 * @returns {object} New deep-cloned scene
 */
export function applyParametersToScene(scene, thetaMap, registry = null) {
    if (!scene || typeof scene !== 'object') {
        throw new Error('applyParametersToScene expects a scene object');
    }
    const cloned = deepClone(scene);

    if (thetaMap instanceof PhysicalParameterRegistry) {
        const reg = thetaMap;
        const resolved = reg.resolveAll(null, { includeUnknowns: false });
        for (const [id, val] of Object.entries(resolved)) {
            if (!isFiniteNum(val)) continue;
            const spec = reg.get(id);
            setByPath(cloned, spec.path, val);
        }
        return cloned;
    }

    if (!thetaMap || typeof thetaMap !== 'object') {
        return cloned;
    }

    if (registry instanceof PhysicalParameterRegistry) {
        // Resolve every parameter impacted by thetaMap (including sharedGroup members)
        const applied = new Set();
        for (const spec of registry.list()) {
            const direct = Object.prototype.hasOwnProperty.call(thetaMap, spec.id);
            const deltaOverride = Object.prototype.hasOwnProperty.call(thetaMap, `${spec.id}.delta`);
            const groupOverride = spec.sharedGroup && Object.prototype.hasOwnProperty.call(thetaMap, spec.sharedGroup);
            if (direct || deltaOverride || groupOverride) {
                const v = registry.resolveValue(spec.id, thetaMap);
                if (isFiniteNum(v)) {
                    setByPath(cloned, spec.path, v);
                    applied.add(spec.id);
                }
            }
        }
        // Also apply any raw path keys not registered in registry (skip .delta helper keys)
        for (const [k, v] of Object.entries(thetaMap)) {
            if (applied.has(k) || k.endsWith('.delta')) continue;
            if (!isFiniteNum(v)) {
                throw new Error(`applyParametersToScene: value for "${k}" must be a finite number`);
            }
            setByPath(cloned, k, v);
        }
        return cloned;
    }

    for (const [path, val] of Object.entries(thetaMap)) {
        if (!isFiniteNum(val)) {
            throw new Error(`applyParametersToScene: value for "${path}" must be a finite number`);
        }
        setByPath(cloned, path, val);
    }
    return cloned;
}
