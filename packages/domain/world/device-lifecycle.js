/**
 * DEVICE & BIOLOGICAL TISSUE LIFECYCLE TRACKER
 *
 * Pure ES module (zero DOM, zero external dependencies).
 *
 * Tracks per-embodiment and per-component persistent stateful degradation and recovery across:
 *   1. Manufactured devices (actuators, transmissions, bearings, thermal stress, battery cycles)
 *   2. Non-graphic biological tissue-integrity, fatigue, impairment, and recovery abstractions
 *
 * Lifecycle states progress monotonically with accumulated damage:
 *   healthy (1.00x torque) -> degraded (0.65x) -> impaired (0.30x) -> shutdown (0.00x)
 *
 * Also provides exact energy-conservation verification (dE/dt = P_in - P_out) and
 * plain-data `.save()` / `.load()` serialization for deterministic sim-snapshot persistence.
 */

export const LIFECYCLE_STATES = Object.freeze(['healthy', 'degraded', 'impaired', 'shutdown']);

export const TORQUE_DERATE_BY_STATE = Object.freeze({
    healthy: 1.0,
    degraded: 0.65,
    impaired: 0.30,
    shutdown: 0.0,
});

export const PRECISION_NOISE_BY_STATE = Object.freeze({
    healthy: 0.0,
    degraded: 0.025,
    impaired: 0.08,
    shutdown: 0.20,
});

const STATE_THRESHOLDS = Object.freeze({
    degraded: 0.25,
    impaired: 0.55,
    shutdown: 0.85,
});

const clamp = (x, lo, hi) => (Number.isFinite(x) ? Math.max(lo, Math.min(hi, x)) : lo);
const clamp01 = x => clamp(x, 0, 1);

function stateForDamage(damage, acuteThermalShutdown = false) {
    if (acuteThermalShutdown || damage >= STATE_THRESHOLDS.shutdown)
        return 'shutdown';
    if (damage >= STATE_THRESHOLDS.impaired)
        return 'impaired';
    if (damage >= STATE_THRESHOLDS.degraded)
        return 'degraded';
    return 'healthy';
}

function defaultComponents(kind) {
    if (kind === 'biological') {
        return {
            tissue: { wear: 0, fatigue: 0, impactDamage: 0, integrity: 1.0, state: 'healthy' },
            joints: { wear: 0, impactDamage: 0, integrity: 1.0, state: 'healthy' },
            metabolic: { fatigue: 0, thermalStress: 0, integrity: 1.0, state: 'healthy' },
        };
    }
    return {
        actuator: { wear: 0, thermalStress: 0, integrity: 1.0, state: 'healthy' },
        transmission: { wear: 0, impactDamage: 0, integrity: 1.0, state: 'healthy' },
        bearing: { wear: 0, integrity: 1.0, state: 'healthy' },
        battery: { cycles: 0, thermalStress: 0, integrity: 1.0, state: 'healthy' },
    };
}

function makeUnitRecord(kind = 'mechanical') {
    return {
        kind: kind === 'biological' ? 'biological' : 'mechanical',
        state: 'healthy',
        wear: 0,
        fatigue: 0,
        thermalStress: 0,
        impactDamage: 0,
        damage: 0,
        integrity: 1.0,
        temperatureC: 22,
        acuteThermalShutdown: false,
        batteryCycles: 0,
        totalWorkJ: 0,
        peakTorqueNm: 0,
        peakImpactN: 0,
        torqueDerateFactor: TORQUE_DERATE_BY_STATE.healthy,
        precisionNoiseScale: PRECISION_NOISE_BY_STATE.healthy,
        components: defaultComponents(kind),
    };
}

function recomputeUnit(rec) {
    rec.wear = clamp01(rec.wear);
    rec.fatigue = clamp01(rec.fatigue);
    rec.thermalStress = clamp01(rec.thermalStress);
    rec.impactDamage = clamp01(rec.impactDamage);
    rec.damage = clamp01(rec.wear + rec.fatigue + rec.thermalStress + rec.impactDamage);
    rec.integrity = clamp01(1 - rec.damage);
    rec.state = stateForDamage(rec.damage, !!rec.acuteThermalShutdown);
    rec.torqueDerateFactor = TORQUE_DERATE_BY_STATE[rec.state];
    rec.precisionNoiseScale = PRECISION_NOISE_BY_STATE[rec.state];

    if (rec.kind === 'biological') {
        const tissue = rec.components.tissue ?? (rec.components.tissue = { wear: 0, fatigue: 0, impactDamage: 0, integrity: 1.0, state: 'healthy' });
        tissue.wear = rec.wear;
        tissue.fatigue = rec.fatigue;
        tissue.impactDamage = rec.impactDamage;
        tissue.integrity = clamp01(1 - clamp01(rec.wear + 0.7 * rec.fatigue + rec.impactDamage));
        tissue.state = stateForDamage(1 - tissue.integrity, false);

        const joints = rec.components.joints ?? (rec.components.joints = { wear: 0, impactDamage: 0, integrity: 1.0, state: 'healthy' });
        joints.wear = rec.wear;
        joints.impactDamage = rec.impactDamage;
        joints.integrity = clamp01(1 - clamp01(rec.wear + rec.impactDamage));
        joints.state = stateForDamage(1 - joints.integrity, false);

        const metabolic = rec.components.metabolic ?? (rec.components.metabolic = { fatigue: 0, thermalStress: 0, integrity: 1.0, state: 'healthy' });
        metabolic.fatigue = rec.fatigue;
        metabolic.thermalStress = rec.thermalStress;
        metabolic.integrity = clamp01(1 - clamp01(rec.fatigue + rec.thermalStress));
        metabolic.state = stateForDamage(1 - metabolic.integrity, !!rec.acuteThermalShutdown);
    }
    else {
        const act = rec.components.actuator ?? (rec.components.actuator = { wear: 0, thermalStress: 0, integrity: 1.0, state: 'healthy' });
        act.wear = clamp01(rec.wear + 0.5 * rec.fatigue);
        act.thermalStress = rec.thermalStress;
        act.integrity = clamp01(1 - clamp01(act.wear + rec.thermalStress));
        act.state = stateForDamage(1 - act.integrity, !!rec.acuteThermalShutdown);

        const trans = rec.components.transmission ?? (rec.components.transmission = { wear: 0, impactDamage: 0, integrity: 1.0, state: 'healthy' });
        trans.wear = clamp01(rec.wear + 0.5 * rec.fatigue);
        trans.impactDamage = rec.impactDamage;
        trans.integrity = clamp01(1 - clamp01(trans.wear + rec.impactDamage));
        trans.state = stateForDamage(1 - trans.integrity, false);

        const bearing = rec.components.bearing ?? (rec.components.bearing = { wear: 0, integrity: 1.0, state: 'healthy' });
        bearing.wear = clamp01(rec.wear + 0.35 * rec.impactDamage);
        bearing.integrity = clamp01(1 - bearing.wear);
        bearing.state = stateForDamage(1 - bearing.integrity, false);

        const bat = rec.components.battery ?? (rec.components.battery = { cycles: 0, thermalStress: 0, integrity: 1.0, state: 'healthy' });
        bat.cycles = rec.batteryCycles;
        bat.thermalStress = rec.thermalStress;
        const cycleWear = clamp01(rec.batteryCycles * 0.0005);
        bat.integrity = clamp01(1 - clamp01(cycleWear + rec.thermalStress));
        bat.state = stateForDamage(1 - bat.integrity, !!rec.acuteThermalShutdown);
    }
    return rec;
}

function clonePlain(v) {
    if (v === null || typeof v !== 'object')
        return v;
    if (Array.isArray(v))
        return v.map(clonePlain);
    const out = {};
    for (const [k, x] of Object.entries(v))
        out[k] = clonePlain(x);
    return out;
}

/**
 * Verify energy conservation: dE/dt = P_in - P_out integrated over an interval -> deltaStoredJ == energyInJ - energyOutJ.
 * Returns { conserved, deltaStoredJ, expectedDeltaJ, energyInJ, energyOutJ, residualJ, absErrorJ, tolJ }.
 */
export function verifyEnergyConservation({ deltaStoredJ, energyInJ, energyOutJ, tolJ = 1e-6 } = {}) {
    const dE = Number(deltaStoredJ);
    const eIn = Number(energyInJ);
    const eOut = Number(energyOutJ);
    const tol = Number.isFinite(tolJ) && tolJ >= 0 ? tolJ : 1e-6;
    if (!Number.isFinite(dE) || !Number.isFinite(eIn) || !Number.isFinite(eOut)) {
        return {
            conserved: false,
            deltaStoredJ: dE,
            expectedDeltaJ: NaN,
            energyInJ: eIn,
            energyOutJ: eOut,
            residualJ: NaN,
            absErrorJ: Infinity,
            tolJ: tol,
        };
    }
    const expectedDeltaJ = eIn - eOut;
    const residualJ = dE - expectedDeltaJ;
    const absErrorJ = Math.abs(residualJ);
    return {
        conserved: absErrorJ <= tol,
        deltaStoredJ: dE,
        expectedDeltaJ,
        energyInJ: eIn,
        energyOutJ: eOut,
        residualJ,
        absErrorJ,
        tolJ: tol,
    };
}

/**
 * Persistent stateful lifecycle tracker for manufactured hardware units and non-graphic biological embodiments.
 */
export class DeviceLifecycleTracker {
    constructor(backingState = null) {
        if (backingState && typeof backingState === 'object' && backingState.units && typeof backingState.units === 'object') {
            this.state = backingState;
        }
        else {
            this.state = { units: {} };
        }
    }

    /** Bind this tracker to a plain-data state object (used after deterministic snapshot restore). */
    bind(backingState) {
        if (!backingState || typeof backingState !== 'object')
            throw Error('DeviceLifecycleTracker.bind requires a plain state object');
        if (!backingState.units || typeof backingState.units !== 'object')
            backingState.units = {};
        this.state = backingState;
        return this;
    }

    /** Ensure a unit record exists and return it. */
    ensure(unit, kind = 'mechanical') {
        if (typeof unit !== 'string' || !unit)
            throw Error('DeviceLifecycleTracker: unit must be a non-empty string');
        if (!this.state.units[unit])
            this.state.units[unit] = makeUnitRecord(kind);
        else if (kind && this.state.units[unit].kind !== kind && this.state.units[unit].totalWorkJ === 0 && this.state.units[unit].damage === 0) {
            this.state.units[unit] = makeUnitRecord(kind);
        }
        return this.state.units[unit];
    }

    /** Read a unit's current lifecycle status (returns healthy defaults if never stepped). */
    get(unit) {
        const rec = this.state.units[unit];
        return rec ? clonePlain(rec) : makeUnitRecord('mechanical');
    }

    /** Current lifecycle state string ('healthy' | 'degraded' | 'impaired' | 'shutdown'). */
    stateOf(unit) {
        return this.state.units[unit]?.state ?? 'healthy';
    }

    /** Current torque derating multiplier in [0, 1]. */
    derateFor(unit) {
        return this.state.units[unit]?.torqueDerateFactor ?? 1.0;
    }

    /**
     * Advance lifecycle wear, overload fatigue, thermal stress, impact damage, and battery cycle wear for `unit`.
     * Normal rated operation below thermal/torque/impact thresholds accumulates negligible wear and stays healthy.
     */
    step({
        unit,
        kind = 'mechanical',
        mechanicalWorkJ = 0,
        peakTorqueNm = 0,
        ratedTorqueNm = 100,
        peakImpactN = 0,
        impactThresholdN = 500,
        temperatureC,
        maxTempC = 75,
        batteryCycleDelta = 0,
        wearPerJoule = 1e-7,
        dt = 0,
    } = {}) {
        const rec = this.ensure(unit, kind);
        const h = Number.isFinite(dt) && dt > 0 ? dt : 0;

        // 1. Cumulative mechanical wear from work done (J)
        const work = Number.isFinite(mechanicalWorkJ) && mechanicalWorkJ > 0 ? mechanicalWorkJ : 0;
        rec.totalWorkJ += work;
        const dWear = work * (Number.isFinite(wearPerJoule) && wearPerJoule >= 0 ? wearPerJoule : 1e-7);
        rec.wear += dWear;

        // 2. Torque overload fatigue (only above ratedTorqueNm)
        const torque = Number.isFinite(peakTorqueNm) ? Math.abs(peakTorqueNm) : 0;
        if (torque > rec.peakTorqueNm)
            rec.peakTorqueNm = torque;
        if (Number.isFinite(ratedTorqueNm) && ratedTorqueNm > 0 && torque > ratedTorqueNm && h > 0) {
            const overload = (torque - ratedTorqueNm) / ratedTorqueNm;
            const dFatigue = h * 0.25 * overload * (1 + overload);
            rec.fatigue += dFatigue;
        }

        // 3. Impact / shock damage (only above impactThresholdN)
        const impact = Number.isFinite(peakImpactN) ? Math.abs(peakImpactN) : 0;
        if (impact > rec.peakImpactN)
            rec.peakImpactN = impact;
        if (Number.isFinite(impactThresholdN) && impactThresholdN > 0 && impact > impactThresholdN) {
            const excess = (impact - impactThresholdN) / impactThresholdN;
            const shockScale = h > 0 ? Math.min(1, Math.max(h, 0.08)) : 0.1;
            rec.impactDamage += Math.min(0.6, 0.25 * excess * shockScale);
        }

        // 4. Thermal stress (only above maxTempC) + acute protective thermal trip
        if (Number.isFinite(temperatureC)) {
            rec.temperatureC = temperatureC;
            const limit = Number.isFinite(maxTempC) && maxTempC > 0 ? maxTempC : 75;
            if (temperatureC > limit && h > 0) {
                const overTemp = (temperatureC - limit) / Math.max(10, limit * 0.2);
                rec.thermalStress += h * 0.18 * overTemp;
            }
            else if (temperatureC <= limit - 10 && h > 0 && rec.thermalStress > 0) {
                // Mild reversible cooling relaxation of transient thermal stress
                rec.thermalStress = Math.max(0, rec.thermalStress - h * 0.01);
            }
            if (temperatureC >= limit + 15)
                rec.acuteThermalShutdown = true;
            else if (rec.acuteThermalShutdown && temperatureC <= limit - 5)
                rec.acuteThermalShutdown = false;
        }

        // 5. Battery equivalent full-cycle aging
        if (Number.isFinite(batteryCycleDelta) && batteryCycleDelta > 0) {
            rec.batteryCycles += batteryCycleDelta;
            rec.wear += batteryCycleDelta * 0.0005;
        }

        recomputeUnit(rec);
        return { unit, ...clonePlain(rec) };
    }

    /**
     * Explicit maintenance / repair of a unit: reduces total damage by `amount` in [0, 1]
     * (amount = 1.0 fully restores healthy state).
     */
    repair(unit, amount = 1.0) {
        const rec = this.ensure(unit);
        const amt = clamp01(amount);
        if (amt >= 1) {
            rec.wear = 0;
            rec.fatigue = 0;
            rec.thermalStress = 0;
            rec.impactDamage = 0;
            rec.acuteThermalShutdown = false;
            rec.temperatureC = Math.min(rec.temperatureC, 22);
        }
        else if (amt > 0 && rec.damage > 0) {
            const target = Math.max(0, rec.damage - amt);
            const scale = target / rec.damage;
            rec.wear *= scale;
            rec.fatigue *= scale;
            rec.thermalStress *= scale;
            rec.impactDamage *= scale;
            if (target < STATE_THRESHOLDS.shutdown)
                rec.acuteThermalShutdown = false;
        }
        recomputeUnit(rec);
        return { unit, ...clonePlain(rec) };
    }

    /**
     * Biological tissue-integrity / fatigue recovery over rest duration `dt` (seconds).
     * For mechanical units, only transient thermal stress relaxes passively; biological units recover
     * fatigue, tissue wear, and non-graphic impact impairment smoothly over time.
     */
    recover(unit, dt = 0, { rate = 0.05, restFactor = 1.0 } = {}) {
        const rec = this.ensure(unit);
        const h = Number.isFinite(dt) && dt > 0 ? dt : 0;
        const r = Number.isFinite(rate) && rate > 0 ? rate : 0.05;
        const rest = Number.isFinite(restFactor) && restFactor > 0 ? restFactor : 1.0;
        if (h <= 0)
            return { unit, ...clonePlain(rec) };

        rec.thermalStress = Math.max(0, rec.thermalStress - r * 1.5 * h);
        if (rec.kind === 'biological') {
            rec.fatigue = Math.max(0, rec.fatigue - r * 2.0 * rest * h);
            rec.impactDamage = Math.max(0, rec.impactDamage - r * 0.6 * rest * h);
            rec.wear = Math.max(0, rec.wear - r * 0.4 * rest * h);
        }
        if (rec.temperatureC > 22)
            rec.temperatureC = Math.max(22, rec.temperatureC - 0.5 * h);
        if (rec.acuteThermalShutdown && rec.temperatureC <= 70)
            rec.acuteThermalShutdown = false;

        recomputeUnit(rec);
        return { unit, ...clonePlain(rec) };
    }

    /** Energy conservation verifier (instance & static convenience wrapper). */
    verifyEnergyConservation(args) {
        return verifyEnergyConservation(args);
    }

    static verifyEnergyConservation(args) {
        return verifyEnergyConservation(args);
    }

    /** Deterministic plain-data snapshot. */
    save() {
        return clonePlain(this.state);
    }

    /** Restore from a `.save()` plain-data snapshot in place. */
    load(saved) {
        const next = saved && typeof saved === 'object' && saved.units && typeof saved.units === 'object'
            ? clonePlain(saved)
            : { units: {} };
        for (const k of Object.keys(this.state.units))
            if (!(k in next.units))
                delete this.state.units[k];
        for (const [k, v] of Object.entries(next.units))
            this.state.units[k] = v;
        return this;
    }
}
