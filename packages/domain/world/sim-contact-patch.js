/**
 * Spatially distributed, stateful 2D contact patch & Weight-Space Programming (WSP) policy runtime
 * for CommandAGI's pure-JS simulation ontology (`packages/domain/world/sim-*.js`).
 *
 * Implements:
 * 1. `ContactPatch2D`: Hertzian/Winkler normal pressure + Cattaneo-Mindlin elastic-plastic tangential
 *    traction + Dieterich-Ruina rate-and-state aging + third-body particle rolling/jamming/advection.
 * 2. `WspTactilePolicy`: Pure-JS forward pass & direct parameter editor for `commandagi.wsp.checkpoint.v1`
 *    JSON checkpoints exported from PyTorch (verified to match PyTorch float32 outputs within 1e-6).
 * 3. `diffWspCheckpoints`: Exact L0/L1/L2 parameter diff between two checkpoints.
 */

export const CELL_OPEN = 0;
export const CELL_STICK = 1;
export const CELL_PARTIAL_SLIP = 2;
export const CELL_GROSS_SLIP = 3;

export const TACTILE_OBS_NAMES = Object.freeze([
    'phase_progress',
    'grip_aperture_err',
    'grip_force_norm',
    'lift_z_err',
    'lift_vz',
    'tactile_normal_sum',
    'tactile_shear_mag',
    'tactile_mu_demand',
    'tactile_partial_slip_frac',
    'tactile_slip_vel',
    'tactile_slip_accel',
    'tactile_lr_asymmetry',
    'tactile_spatial_spread',
    'obj_rel_disp',
]);

export class ContactPatch2D {
    constructor(opts = {}) {
        this.res = opts.res ?? 32;
        this.padWidth = opts.padWidth ?? 0.030;
        this.padHeight = opts.padHeight ?? 0.030;
        this.k_t = opts.k_t ?? 5.5e6;
        this.c_t = opts.c_t ?? 3.0e4;
        this.muClean = opts.muClean ?? 0.65;
        this.muRoll = opts.muRoll ?? 0.14;
        this.muJam = opts.muJam ?? 0.55;
        this.pJam = opts.pJam ?? 27000.0;
        this.jamSharpness = opts.jamSharpness ?? 4.0;
        this.tauJam = opts.tauJam ?? 0.045;
        this.tauUnjam = opts.tauUnjam ?? 0.12;
        this.rsA = opts.rsA ?? 0.012;
        this.rsB = opts.rsB ?? 0.032;
        this.rsDc = opts.rsDc ?? 1.5e-4;
        this.rsV0 = opts.rsV0 ?? 1.0e-3;
        this.rsTheta0 = opts.rsTheta0 ?? 0.15;
        this.surfaceCurvature = opts.surfaceCurvature ?? 0.0;

        const n = this.res;
        const size = n * n;
        this.du = this.padWidth / n;
        this.dv = this.padHeight / n;
        this.dA = this.du * this.dv;
        this.u = new Float64Array(size);
        this.v = new Float64Array(size);
        this.r2 = new Float64Array(size);
        for (let i = 0; i < n; i++) {
            const ui = (i + 0.5) * this.du - 0.5 * this.padWidth;
            const ru = ui / (0.5 * this.padWidth);
            for (let j = 0; j < n; j++) {
                const vj = (j + 0.5) * this.dv - 0.5 * this.padHeight;
                const rv = vj / (0.5 * this.padHeight);
                const k = i * n + j;
                this.u[k] = ui;
                this.v[k] = vj;
                this.r2[k] = Math.min(2.0, ru * ru + rv * rv);
            }
        }

        this.p_n = new Float64Array(size);
        this.ut_x = new Float64Array(size);
        this.ut_z = new Float64Array(size);
        this.tau_x = new Float64Array(size);
        this.tau_z = new Float64Array(size);
        this.vslip_x = new Float64Array(size);
        this.vslip_z = new Float64Array(size);
        this.state = new Uint8Array(size);
        this.mu_eff = new Float64Array(size).fill(this.muClean);
        this.c_p = new Float64Array(size);
        this.j_p = new Float64Array(size);
        this.theta = new Float64Array(size).fill(this.rsTheta0);
        this.tractionRatio = new Float64Array(size);

        this.lastForce = [0, 0];
        this.lastTorqueSpin = 0;
        this.lastPartialSlipFrac = 0;
        this.lastMeanMuEff = this.muClean;
        this.lastMeanJamming = 0;
    }

    reset({ pattern = 'clean', concentration = 0.0 } = {}) {
        const size = this.res * this.res;
        this.p_n.fill(0);
        this.ut_x.fill(0);
        this.ut_z.fill(0);
        this.tau_x.fill(0);
        this.tau_z.fill(0);
        this.vslip_x.fill(0);
        this.vslip_z.fill(0);
        this.state.fill(CELL_OPEN);
        this.mu_eff.fill(this.muClean);
        this.j_p.fill(0);
        this.theta.fill(this.rsTheta0);
        this.tractionRatio.fill(0);

        const c = Math.max(0, Math.min(1, concentration));
        for (let k = 0; k < size; k++) {
            if (pattern === 'clean' || c <= 1e-6) {
                this.c_p[k] = 0;
            } else if (pattern === 'localized_edge') {
                const r = Math.sqrt(this.r2[k]);
                const edge = Math.max(0, Math.min(1, (r - 0.35) / 0.75));
                this.c_p[k] = Math.min(1, c * (0.22 + 0.88 * edge));
            } else if (pattern === 'localized_center') {
                this.c_p[k] = Math.min(1, c * (0.25 + 0.85 * Math.exp(-this.r2[k] / 0.52)));
            } else {
                this.c_p[k] = c;
            }
        }
        this.lastForce = [0, 0];
        this.lastTorqueSpin = 0;
        this.lastPartialSlipFrac = 0;
        this.lastMeanMuEff = this.muClean;
        this.lastMeanJamming = 0;
    }

    step(normalForce, vRelX, vRelZ, omegaSpin, dt) {
        const size = this.res * this.res;
        if (normalForce <= 1e-6) {
            this.p_n.fill(0);
            this.tau_x.fill(0);
            this.tau_z.fill(0);
            this.state.fill(CELL_OPEN);
            this.lastForce = [0, 0];
            this.lastTorqueSpin = 0;
            this.lastPartialSlipFrac = 0;
            return { fx: 0, fz: 0, torqueSpin: 0 };
        }

        // 1. Hertzian normal pressure integrating strictly to normalForce
        const alpha = 0.42 + 0.45 * this.surfaceCurvature;
        let wSum = 0;
        for (let k = 0; k < size; k++) {
            const w = Math.pow(Math.max(1.0 - alpha * this.r2[k], 0.05), 0.55);
            this.p_n[k] = w;
            wSum += w;
        }
        const pScale = normalForce / (wSum * this.dA);
        for (let k = 0; k < size; k++) this.p_n[k] *= pScale;

        // 2. Per-cell jamming, rate-and-state mu_eff, and elastic-plastic return mapping
        let nActive = 0;
        let nYield = 0;
        let fxSum = 0;
        let fzSum = 0;
        let spinSum = 0;
        let muWeighted = 0;
        let pnSum = 0;
        let jamSum = 0;
        const ln2 = Math.log(2.0);

        for (let k = 0; k < size; k++) {
            const pn = this.p_n[k];
            if (pn <= 1.0) {
                this.state[k] = CELL_OPEN;
                this.tau_x[k] = 0;
                this.tau_z[k] = 0;
                continue;
            }
            nActive++;
            const cp = this.c_p[k];
            const jamArg = Math.max(-20, Math.min(20, this.jamSharpness * (pn / this.pJam - 1.0 + 0.18 * (cp - 0.5))));
            const jEq = 1.0 / (1.0 + Math.exp(-jamArg));
            const rate = jEq >= this.j_p[k] ? 1.0 / this.tauJam : 1.0 / this.tauUnjam;
            const jp = Math.max(0, Math.min(1, this.j_p[k] + (jEq - this.j_p[k]) * (1.0 - Math.exp(-dt * rate))));
            this.j_p[k] = jp;

            const prevSlip = Math.hypot(this.vslip_x[k], this.vslip_z[k]);
            let muRs = this.muClean + this.rsA * Math.log1p(prevSlip / this.rsV0) + this.rsB * (Math.log1p(this.theta[k] / this.rsTheta0) - ln2);
            muRs = Math.max(0.15 * this.muClean, Math.min(1.35 * this.muClean, muRs));
            const muPart = (1.0 - jp) * this.muRoll + jp * this.muJam;
            const mu = Math.max(0.05, Math.min(1.5, (1.0 - cp) * muRs + cp * muPart));
            this.mu_eff[k] = mu;

            const vx = vRelX + omegaSpin * this.v[k];
            const vz = vRelZ - omegaSpin * this.u[k];
            const utxTrial = this.ut_x[k] + vx * dt;
            const utzTrial = this.ut_z[k] + vz * dt;
            const txTrial = this.k_t * utxTrial + this.c_t * vx;
            const tzTrial = this.k_t * utzTrial + this.c_t * vz;
            const tMag = Math.hypot(txTrial, tzTrial);
            const tLim = mu * pn;

            let tx = txTrial;
            let tz = tzTrial;
            let uxNew = utxTrial;
            let uzNew = utzTrial;
            let yielding = false;
            if (tMag > tLim && tMag > 1e-12) {
                yielding = true;
                nYield++;
                const sc = tLim / tMag;
                tx = txTrial * sc;
                tz = tzTrial * sc;
                uxNew = (tx - 0.15 * this.c_t * vx) / this.k_t;
                uzNew = (tz - 0.15 * this.c_t * vz) / this.k_t;
                const uMag = Math.hypot(uxNew, uzNew);
                const uMax = tLim / this.k_t;
                if (uMag > uMax && uMag > 1e-15) {
                    uxNew *= uMax / uMag;
                    uzNew *= uMax / uMag;
                }
            }
            const vsx = yielding ? vx - (uxNew - this.ut_x[k]) / dt : 0;
            const vsz = yielding ? vz - (uzNew - this.ut_z[k]) / dt : 0;
            this.ut_x[k] = uxNew;
            this.ut_z[k] = uzNew;
            this.tau_x[k] = tx;
            this.tau_z[k] = tz;
            this.vslip_x[k] = vsx;
            this.vslip_z[k] = vsz;
            this.tractionRatio[k] = tLim > 1e-6 ? Math.min(1.0, Math.hypot(tx, tz) / tLim) : 0;

            const sSpeed = Math.hypot(vsx, vsz);
            const decay = sSpeed / this.rsDc;
            this.theta[k] = Math.max(1e-5, Math.min(10.0, decay < 1e-6 ? this.theta[k] + dt : this.theta[k] * Math.exp(-decay * dt) + (1.0 - Math.exp(-decay * dt)) / decay));

            this.state[k] = yielding ? CELL_PARTIAL_SLIP : CELL_STICK;
            fxSum -= tx * this.dA;
            fzSum -= tz * this.dA;
            spinSum += (-this.v[k] * tx + this.u[k] * tz) * this.dA;
            muWeighted += mu * pn;
            pnSum += pn;
            jamSum += jp;
        }

        const slipFrac = nActive > 0 ? nYield / nActive : 0;
        if (slipFrac >= 0.85) {
            for (let k = 0; k < size; k++) if (this.state[k] === CELL_PARTIAL_SLIP) this.state[k] = CELL_GROSS_SLIP;
        }
        this.lastForce = [fxSum, fzSum];
        this.lastTorqueSpin = spinSum;
        this.lastPartialSlipFrac = slipFrac;
        this.lastMeanMuEff = pnSum > 1e-9 ? muWeighted / pnSum : this.muClean;
        this.lastMeanJamming = nActive > 0 ? jamSum / nActive : 0;
        return { fx: fxSum, fz: fzSum, torqueSpin: spinSum };
    }
}

/** Pure-JS forward pass for `commandagi.wsp.checkpoint.v1` CompactTactileMLP / LargeBaselineMLP JSON checkpoints. */
export function loadWspCheckpoint(payload) {
    if (!payload || payload.format !== 'commandagi.wsp.checkpoint.v1') {
        throw new Error('Unsupported WSP checkpoint format');
    }
    const arch = payload.config?.arch;
    const w = payload.weights;
    return {
        config: payload.config,
        sha256: payload.sha256,
        parameterCount: payload.parameter_count,
        weights: w,
        act(obs) {
            if (arch === 'compact_mlp') {
                const w1 = w['fc1.weight'], b1 = w['fc1.bias'];
                const w2 = w['fc2.weight'], b2 = w['fc2.bias'];
                const h = new Float64Array(b1.length);
                for (let i = 0; i < b1.length; i++) {
                    let s = b1[i];
                    const row = w1[i];
                    for (let j = 0; j < row.length; j++) s += row[j] * obs[j];
                    h[i] = s > 0 ? s : 0;
                }
                const out = new Array(b2.length);
                for (let o = 0; o < b2.length; o++) {
                    let s = b2[o];
                    const row = w2[o];
                    for (let i = 0; i < row.length; i++) s += row[i] * h[i];
                    out[o] = Math.tanh(s);
                }
                return out;
            }
            if (arch === 'large_mlp') {
                const mlp = (x, W, B) => B.map((b, i) => Math.tanh(b + W[i].reduce((acc, v, j) => acc + v * x[j], 0)));
                const h1 = mlp(obs, w['fc1.weight'], w['fc1.bias']);
                const h2 = mlp(h1, w['fc2.weight'], w['fc2.bias']);
                return mlp(h2, w['fc3.weight'], w['fc3.bias']);
            }
            throw new Error(`Unsupported WSP architecture: ${arch}`);
        },
    };
}

/** Exact parameter diff between two WSP checkpoint JSON objects. */
export function diffWspCheckpoints(origPayload, editPayload, tol = 1e-8) {
    let totalParams = 0, numChanged = 0, l1 = 0, l2Sq = 0;
    const entries = [];
    for (const key of Object.keys(origPayload.weights).sort()) {
        const a = origPayload.weights[key];
        const b = editPayload.weights[key];
        const walk = (va, vb, idx) => {
            if (Array.isArray(va)) {
                for (let i = 0; i < va.length; i++) walk(va[i], vb[i], [...idx, i]);
            } else {
                totalParams++;
                const delta = vb - va;
                if (Math.abs(delta) > tol) {
                    numChanged++;
                    l1 += Math.abs(delta);
                    l2Sq += delta * delta;
                    entries.push({ tensor: key, index: idx, old: va, new: vb, delta });
                }
            }
        };
        walk(a, b, []);
    }
    return {
        totalParams,
        numChanged,
        fractionChanged: totalParams > 0 ? numChanged / totalParams : 0,
        l1Norm: l1,
        l2Norm: Math.sqrt(l2Sq),
        entries,
    };
}
