/**
 * System kernels of the simulation format (world/sim.js `systems`) beyond the plain ODE: a reaction network, a spiking
 * neuron population and a lumped network. Pure and deterministic (random connectivity and noise come from the system's
 * seed). Each system holds its own state vector and writes what it records (world/sim.js `systemState`) into the
 * engine's shared vars, where equations read it as `<system>.<name>`.
 *
 *   reactions   species amounts (mol/L) under mass-action kinetics: "2 A + B -> C", "A <-> B"; a rate constant is a
 *               number, an equation, or Arrhenius A exp(-Ea / (R T)) at the system's temperature T (a number or an
 *               equation: a file writes pyrolysis as a heating ramp). RK4 in `substeps` per step.
 *   neurons     populations of Izhikevich neurons (2003: v' = 0.04 v^2 + 5 v + 140 - u + I, u' = a (b v - u), a spike at
 *               30 mV resets v = c, u += d; time in ms, v in mV), random connections with probability p and a weight
 *               added to each target's input on a spike, an input current per group (an equation) and Gaussian noise.
 *   network     a lumped network, the hydraulic (vessels, the heart's valves) and electrical (R, C, L) analogy at once:
 *               nodes with a compliance C (C dp/dt = inflow - outflow) or a fixed pressure; edges with a resistance R
 *               (q = dp / R), an inertance L (L dq/dt = dp - R q), a valve (flow only from -> to) or a flow source.
 */
import { parseReaction } from './sim.js';
import { rng } from './sim-particles.js';
export const R_GAS = 8.314462618;
/** RK4 (or Euler) on a state vector y with derivative f(y, out); scratch: 5 arrays of y's length. */
export function stepVector(y, f, dt, method, scratch) {
    const n = y.length, [y0, k1, k2, k3, k4] = scratch;
    y0.set(y);
    f(y, k1);
    if (method === 'euler') {
        for (let i = 0; i < n; i++)
            y[i] = y0[i] + dt * k1[i];
        return;
    }
    for (let i = 0; i < n; i++)
        y[i] = y0[i] + dt / 2 * k1[i];
    f(y, k2);
    for (let i = 0; i < n; i++)
        y[i] = y0[i] + dt / 2 * k2[i];
    f(y, k3);
    for (let i = 0; i < n; i++)
        y[i] = y0[i] + dt * k3[i];
    f(y, k4);
    for (let i = 0; i < n; i++)
        y[i] = y0[i] + dt / 6 * (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i]);
}
const scratchOf = n => [0, 1, 2, 3, 4].map(() => new Float64Array(n));
/**
 * Build a system. `compile(src)` turns an equation (or a number) into (vars) => number. Returns { spec, names, step(vars,
 * dt), write(vars, slots), reset(), extra? } where names are systemState(spec) in order.
 */
export function createSystem(spec, compile) {
    if (spec.kind === 'reactions')
        return reactions(spec, compile);
    if (spec.kind === 'neurons')
        return neurons(spec, compile);
    return network(spec, compile);
}
function reactions(spec, compile) {
    const names = Object.keys(spec.species), index = Object.fromEntries(names.map((n, i) => [n, i]));
    const T = compile(spec.temperature ?? 298.15);
    const rs = spec.reactions.map(r => {
        const eq = parseReaction(r.eq), side = s => s.map(x => [index[x.name], x.n]);
        const rate = (k, A, Ea) => k !== undefined ? { k: compile(k) } : { A, Ea };
        return { left: side(eq.left), right: side(eq.right), fwd: rate(r.k, r.A, r.Ea), rev: eq.reversible ? rate(r.k_rev, r.A_rev, r.Ea_rev) : null };
    });
    const y = new Float64Array(names.length), init = names.map(n => spec.species[n]), scratch = scratchOf(names.length), kf = new Float64Array(rs.length), kb = new Float64Array(rs.length);
    let temp = 298.15;
    const f = (c, out) => {
        out.fill(0);
        for (let r = 0; r < rs.length; r++) {
            const x = rs[r];
            let fwd = kf[r];
            for (const [i, n] of x.left)
                fwd *= n === 1 ? Math.max(c[i], 0) : Math.pow(Math.max(c[i], 0), n);
            let net = fwd;
            if (x.rev) {
                let back = kb[r];
                for (const [i, n] of x.right)
                    back *= n === 1 ? Math.max(c[i], 0) : Math.pow(Math.max(c[i], 0), n);
                net -= back;
            }
            for (const [i, n] of x.left)
                out[i] -= n * net;
            for (const [i, n] of x.right)
                out[i] += n * net;
        }
    };
    const k = (rate, vars) => rate.k ? rate.k(vars) : rate.A * Math.exp(-rate.Ea / (R_GAS * temp));
    return {
        spec, names: [...names, 'T'],
        reset() { y.set(init); },
        step(vars, dt) {
            temp = T(vars);
            rs.forEach((x, r) => { kf[r] = k(x.fwd, vars); kb[r] = x.rev ? k(x.rev, vars) : 0; });
            const sub = spec.substeps ?? 1, h = dt / sub;
            for (let s = 0; s < sub; s++)
                stepVector(y, f, h, spec.method ?? 'rk4', scratch);
        },
        write(vars, slots) {
            for (let i = 0; i < y.length; i++)
                vars[slots[i]] = y[i];
            vars[slots[y.length]] = temp;
        },
        prime(vars) { temp = T(vars); },
        /** Its whole state, and back to it (sim-save.js). */
        save: () => ({ y: Array.from(y), temp }),
        load(s) { y.set(s.y); temp = s.temp; }
    };
}
function gauss(r) { const u = Math.max(r(), 1e-300), v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }
function neurons(spec, compile) {
    const groups = spec.groups, count = groups.reduce((a, g) => a + g.count, 0), start = [];
    let at = 0;
    for (const g of groups) {
        start.push(at);
        at += g.count;
    }
    const v = new Float64Array(count), u = new Float64Array(count), I = new Float64Array(count), last = new Float64Array(count), a = new Float64Array(count), b = new Float64Array(count), c = new Float64Array(count), d = new Float64Array(count), grp = new Int32Array(count);
    groups.forEach((g, gi) => { for (let i = start[gi]; i < start[gi] + g.count; i++) {
        a[i] = g.a;
        b[i] = g.b;
        c[i] = g.c;
        d[i] = g.d;
        grp[i] = gi;
    } });
    const inputs = groups.map(g => compile(g.input ?? 0)), noise = groups.map(g => g.noise ?? 0), gindex = Object.fromEntries(groups.map((g, i) => [g.id, i]));
    // Outgoing connections (compressed rows): drawn once from the seed, in a fixed order, so that the file fixes the network.
    let offsets, targets, weights;
    const wire = () => {
        const r = rng((spec.seed ?? 0) + 7), rows = Array.from({ length: count }, () => []);
        for (const con of spec.connect ?? []) {
            const from = gindex[con.from], to = gindex[con.to];
            for (let i = start[from]; i < start[from] + groups[from].count; i++)
                for (let j = start[to]; j < start[to] + groups[to].count; j++)
                    if (i !== j && r() < con.p)
                        rows[i].push([j, con.weight]);
        }
        offsets = new Int32Array(count + 1);
        rows.forEach((row, i) => { offsets[i + 1] = offsets[i] + row.length; });
        targets = new Int32Array(offsets[count]);
        weights = new Float64Array(offsets[count]);
        rows.forEach((row, i) => row.forEach(([j, w], q) => { targets[offsets[i] + q] = j; weights[offsets[i] + q] = w; }));
    };
    wire();
    let random = rng((spec.seed ?? 0) + 11), rate = 0, t = 0, fired = new Int32Array(count), nf = 0, spikesLast = 0;
    const ext = new Float64Array(groups.length);
    return {
        spec, names: ['rate', 'v'], count,
        get synapses() { return targets.length; },
        reset() {
            random = rng((spec.seed ?? 0) + 11);
            rate = 0;
            t = 0;
            nf = 0;
            for (let i = 0; i < count; i++) {
                v[i] = -65;
                u[i] = b[i] * -65;
                I[i] = 0;
                last[i] = -1;
            }
        },
        step(vars, dt) {
            for (let gi = 0; gi < groups.length; gi++)
                ext[gi] = inputs[gi](vars);
            const ms = dt * 1000, sub = Math.max(1, Math.ceil(ms / 0.5)), h = ms / sub;
            let spikes = 0;
            for (let s = 0; s < sub; s++) {
                // Input this sub-step: the group's current, noise, and the weights of the spikes of the previous one.
                for (let i = 0; i < count; i++) {
                    const gi = grp[i];
                    I[i] += ext[gi] + (noise[gi] ? noise[gi] * gauss(random) : 0);
                }
                for (let q = 0; q < nf; q++) {
                    const j = fired[q];
                    for (let k = offsets[j]; k < offsets[j + 1]; k++)
                        I[targets[k]] += weights[k];
                }
                nf = 0;
                const tNow = t + (s + 1) * h / 1000;
                for (let i = 0; i < count; i++) {
                    let vi = v[i], ui = u[i];
                    // Two half steps for v (Izhikevich's own scheme, for stability), one for u.
                    vi += h / 2 * (0.04 * vi * vi + 5 * vi + 140 - ui + I[i]);
                    vi += h / 2 * (0.04 * vi * vi + 5 * vi + 140 - ui + I[i]);
                    ui += h * a[i] * (b[i] * vi - ui);
                    if (vi >= 30) {
                        vi = c[i];
                        ui += d[i];
                        last[i] = tNow;
                        fired[nf++] = i;
                        spikes++;
                    }
                    v[i] = vi;
                    u[i] = ui;
                    I[i] = 0;
                }
            }
            t += dt;
            spikesLast = spikes;
            // Population rate (spikes per neuron per second), smoothed with a 50 ms time constant.
            const inst = spikes / count / dt, alpha = 1 - Math.exp(-dt / 0.05);
            rate += alpha * (inst - rate);
        },
        write(vars, slots) {
            vars[slots[0]] = rate;
            let s = 0;
            for (let i = 0; i < count; i++)
                s += v[i];
            vars[slots[1]] = s / count;
        },
        /** Its whole state, and back to it (sim-save.js). */
        save: () => ({ v: Array.from(v), u: Array.from(u), I: Array.from(I), last: Array.from(last), fired: Array.from(fired.subarray(0, nf)), nf, rate, t, spikesLast, random: random.state() }),
        load(s) { v.set(s.v); u.set(s.u); I.set(s.I); last.set(s.last); fired.set(s.fired); nf = s.nf; rate = s.rate; t = s.t; spikesLast = s.spikesLast; random.seek(s.random); },
        /** Each neuron's v, then the time of its last spike (-1 before its first), at `at` of a frame. */
        record(out, at) {
            out.set(v, at);
            out.set(last, at + count);
        },
        get spikes() { return spikesLast; }
    };
}
function network(spec, compile) {
    const nodes = Object.keys(spec.nodes), edges = spec.edges, nIndex = Object.fromEntries(nodes.map((n, i) => [n, i]));
    const node = n => n === 'ground' ? -1 : nIndex[n];
    const dyn = nodes.map((n, i) => spec.nodes[n].fixed === undefined ? i : -1).filter(i => i >= 0), fixedFns = nodes.map(n => spec.nodes[n].fixed !== undefined ? compile(spec.nodes[n].fixed) : null);
    const inert = edges.map((e, i) => e.L ? i : -1).filter(i => i >= 0), flowFns = edges.map(e => e.flow !== undefined ? compile(e.flow) : null);
    const from = Int32Array.from(edges.map(e => node(e.from))), to = Int32Array.from(edges.map(e => node(e.to)));
    const R = Float64Array.from(edges.map(e => e.R ?? 0)), L = Float64Array.from(edges.map(e => e.L ?? 0)), valve = Uint8Array.from(edges.map(e => e.valve ? 1 : 0)), C = Float64Array.from(nodes.map(n => spec.nodes[n].C ?? 0));
    const p = new Float64Array(nodes.length), q = new Float64Array(edges.length), fixedP = new Float64Array(nodes.length), srcQ = new Float64Array(edges.length);
    const y = new Float64Array(dyn.length + inert.length), scratch = scratchOf(y.length);
    const unpack = s => { dyn.forEach((i, k) => { p[i] = s[k]; }); for (let i = 0; i < nodes.length; i++)
        if (fixedFns[i])
            p[i] = fixedP[i]; inert.forEach((e, k) => { q[e] = s[dyn.length + k]; }); };
    const flows = () => {
        for (let e = 0; e < edges.length; e++) {
            if (flowFns[e]) {
                q[e] = srcQ[e];
                continue;
            }
            if (L[e])
                continue;
            const dp = (from[e] >= 0 ? p[from[e]] : 0) - (to[e] >= 0 ? p[to[e]] : 0);
            q[e] = valve[e] ? Math.max(0, dp) / R[e] : dp / R[e];
        }
    };
    const net = new Float64Array(nodes.length);
    // The shortest time constant: each compliant node against the resistances that touch it, each inertance against its resistance.
    // An inertance edge or a flow source does not conduct dp / R into its node (its flow is a state or a given), so its R
    // does not count here; counting it made an LC loop with a small R take 20 000 sub-steps a step.
    let tauMin = Infinity;
    dyn.forEach(i => { let g = 0; for (let e = 0; e < edges.length; e++)
        if ((from[e] === i || to[e] === i) && R[e] > 0 && !L[e] && !flowFns[e])
            g += 1 / R[e]; if (g > 0)
        tauMin = Math.min(tauMin, C[i] / g); });
    for (const e of inert)
        if (R[e] > 0)
            tauMin = Math.min(tauMin, L[e] / R[e]);
    for (const e of inert)
        for (const i of [from[e], to[e]])
            if (i >= 0 && C[i] > 0)
                tauMin = Math.min(tauMin, Math.sqrt(L[e] * C[i]) / 2);
    const f = (s, out) => {
        unpack(s);
        flows();
        net.fill(0);
        for (let e = 0; e < edges.length; e++) {
            if (from[e] >= 0)
                net[from[e]] -= q[e];
            if (to[e] >= 0)
                net[to[e]] += q[e];
        }
        dyn.forEach((i, k) => { out[k] = net[i] / C[i]; });
        inert.forEach((e, k) => { const dp = (from[e] >= 0 ? p[from[e]] : 0) - (to[e] >= 0 ? p[to[e]] : 0); out[dyn.length + k] = (dp - R[e] * q[e]) / L[e]; });
    };
    return {
        spec, names: [...nodes, ...edges.map(e => e.id)],
        reset() { dyn.forEach((i, k) => { y[k] = spec.nodes[nodes[i]].p ?? 0; }); inert.forEach((_, k) => { y[dyn.length + k] = 0; }); },
        step(vars, dt) {
            for (let i = 0; i < nodes.length; i++)
                if (fixedFns[i])
                    fixedP[i] = fixedFns[i](vars);
            for (let e = 0; e < edges.length; e++)
                if (flowFns[e])
                    srcQ[e] = flowFns[e](vars);
            // As many sub-steps as the fastest time constant needs (RC at a node, L/R on an edge), at least `substeps`.
            const sub = Math.max(spec.substeps ?? 1, Math.min(100000, Math.ceil(dt / (0.5 * tauMin)))), h = dt / sub;
            for (let s = 0; s < sub; s++)
                stepVector(y, f, h, spec.method ?? 'rk4', scratch);
            unpack(y);
            flows();
        },
        write(vars, slots) {
            for (let i = 0; i < nodes.length; i++)
                vars[slots[i]] = p[i];
            for (let e = 0; e < edges.length; e++)
                vars[slots[nodes.length + e]] = q[e];
        },
        prime(vars) {
            for (let i = 0; i < nodes.length; i++)
                if (fixedFns[i])
                    fixedP[i] = fixedFns[i](vars);
            for (let e = 0; e < edges.length; e++)
                if (flowFns[e])
                    srcQ[e] = flowFns[e](vars);
            unpack(y);
            flows();
        },
        /** Its whole state, and back to it (sim-save.js). */
        save: () => ({ y: Array.from(y), p: Array.from(p), q: Array.from(q), fixedP: Array.from(fixedP), srcQ: Array.from(srcQ) }),
        load(s) { y.set(s.y); p.set(s.p); q.set(s.q); fixedP.set(s.fixedP); srcQ.set(s.srcQ); }
    };
}
