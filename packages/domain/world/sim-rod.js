/**
 * Rods (world/sim.js `particles`, kind `rod`): elastic rods in SI units, with plasticity, stepped by XPBD as Cosserat
 * rods (Kugelstadt and Schömer 2016, "Position and orientation based Cosserat rods"; compliance as in Macklin,
 * Müller and Chentanez 2016). Each strand's constraints are solved together, exactly, each iteration (a banded direct
 * solve: Deul, Kugelstadt, Weiler and Bender 2018), so a stiff rod carries a load from its tip to its root in one
 * iteration and acts with its own stiffness at any step. A wire, a component's lead, a string, a
 * hair, a cable, a flat flex and a spring are rods: what differs is the section and the material.
 *
 * A rod is a chain of nodes (particles) and, per edge between two nodes, an orientation (a quaternion: its material
 * frame d1, d2, d3, d3 along the edge). Per edge, a stretch-shear constraint (p1 − p0) / l − d3 = 0; per two edges, a
 * bend-twist constraint on the Darboux vector Ω = Im(q̄0 q1) against its rest value. Ω is half the turn between the
 * two frames, so for a turn θ over ℓ (the distance between the edges' middles) the energy ½ (EI / ℓ) θ² is
 * ½ (4 EI / ℓ) Ω²: the constraint's stiffness per component is 4 EI1 / ℓ, 4 EI2 / ℓ (bend about d1 and d2) and
 * 4 GJ / ℓ (twist about d3). A rod does not shear (Kirchhoff): its shear is held as stiff as its stretch.
 *
 * The law (`rodLaw`, SI): density kg/m; stretch N against strain (a number, a table or { poly }, as a fabric's tension
 * curve); bend [EI1, EI2] N·m²; twist GJ N·m²; yield { strain, curvature (1/m: one, or [about d1, about d2]), twist
 * (rad/m) }; hardening, the
 * slope beyond yield as a share of the elastic one (0: perfectly plastic). A law is given as it is (`rod.law`: a
 * string, a measured cable) or made from a section and its solids' moduli (`rod.section`, `rod.material` or the
 * section's layers: a conductor in its insulation).
 *
 * Plasticity (a resultant model, linear hardening): after each sub-step, where a pair's elastic bending curvature
 * |κ − κ0| passes its yield κy, the rest curvature κ0 moves toward κ so the elastic part is κy + h (|κ − κ0| − κy),
 * and κy grows to it; twist and stretch the same. Below yield a rod springs back; past it it keeps a set of
 * (1 − h)(κ − κy) when unloaded. A composite yields with its first layer to yield; the others' elastic share is
 * lumped into the one rest shape.
 *
 * Ends (`rod.attach`): a node held at a point of a body or of the world: `pin` (the point), `solder` and `crimp` (the
 * point and the direction the rod leaves it: a bend and twist between the joint's frame and its end edge), `insert`
 * (in a socket: the end and the node above it held on its axis, so it is clamped coaxial; pulled out harder than
 * `retention` N over 1/240 s it is drawn out by the excess, and out of the mouth it is released). An end is put into a
 * socket while the world runs by `seatRod` (the session's `seat` command): its tip must be at the socket's mouth and point
 * into it (SEAT_REACH, SEAT_COS), and it is then pressed in to SEAT_DEPTH of the socket at the speed a lead slips.
 *
 * Contact: each node against the ground, the walls and the bodies it names on their real surfaces (as a cloth's
 * particles: world/sim-cloth.js), against a cloth it names (its triangles now, thickened by both radii), and every
 * segment against every other segment of the set and of the rods it names (capsules, with Coulomb friction), its
 * own strand included past its near neighbours. A node on a body is held along the body's normal in its strand's
 * direct solve while the contact pushes (contactInSolve). The bodies are pushed back: each step records, per body it
 * touched, the impulse its nodes' contacts took (`rod.contact`), which the engine applies to them (sim-engine.js
 * pushRodBodies); a part whose leads are in sockets is held by them as a seat there (seatParts).
 * Pure: typed arrays, no DOM, no network.
 */
import { tensionCurve, tensionAt, curveError, nearBodies, collideParticle, coulomb, pushOutOfTriangles, solveGrab, triangleIndex } from './sim-cloth.js';
/** The most sub-steps a rod that counts them (`substeps`) takes in one engine step unless it says (`max_substeps`). */
export const MAX_ROD_SUBSTEPS = 64;
/**
 * The longest sub-step a rod takes unless it counts them (`substeps`) (s): a whole number of them makes a step at 60,
 * 120, 240, 480, 600 and 1200 Hz (10 at 240 Hz, 2 at 1200 Hz), so those rates step a rod alike.
 */
export const ROD_SUBSTEP = 1 / 2400;
/**
 * How long a set separates strands laid through each other without speed, from its start (s): its first step at 240 Hz.
 * A time, not a step: a step is 0.83 ms at 1200 Hz, and what is left after it was flung at 5 times the speed.
 */
const START_S = 1 / 240;
/**
 * How many times an iteration pushes a set's segments apart. A stack of flat flexes crossing at one point is pushed
 * apart one layer a pass: at one pass an iteration, eight flexes over a dome stayed up to 0.13 mm into each other (of
 * their 0.15 mm), the direct solve put them back each iteration, and the stack slept or buzzed by the sub-step count
 * (asleep at 8 a 240 Hz step, not at 11, 16 or 32). At 8 passes it sleeps at every count from 8 to 32.
 */
const SEGMENT_PASSES = 8;
/** Holds an end can have. */
export const ROD_HOLDS = Object.freeze(['pin', 'solder', 'crimp', 'insert']);
// ---- the law, from a section and its materials --------------------------------------------------------------------
/**
 * A section's geometry (SI): area, second moments about d1 and d2, torsion constant, and the distance from the centre
 * to its outer fibre in bending about d1 and d2 and in twist. `{ d }` a solid circle; `{ d, wall }` a tube; `{ w, h }`
 * a rectangle, w along d1 and h along d2 (a ribbon: a flat flex, a strip). `inner` the diameter it starts at (a layer).
 */
export function sectionGeometry(s, inner = 0) {
    if (s.w !== undefined) {
        const w = s.w, h = s.h, a = Math.max(w, h), b = Math.min(w, h);
        // A rectangle's torsion constant (Roark, table 10.7, case 4).
        const J = a * b ** 3 * (1 / 3 - 0.21 * (b / a) * (1 - b ** 4 / (12 * a ** 4)));
        return { A: w * h, I1: w * h ** 3 / 12, I2: h * w ** 3 / 12, J, c1: h / 2, c2: w / 2, ct: b / 2, outer: Math.max(w, h) / 2, contact: b / 2 };
    }
    const D = s.d, Di = s.wall !== undefined ? Math.max(0, D - 2 * s.wall) : inner;
    const A = Math.PI * (D * D - Di * Di) / 4, I = Math.PI * (D ** 4 - Di ** 4) / 64;
    return { A, I1: I, I2: I, J: 2 * I, c1: D / 2, c2: D / 2, ct: D / 2, outer: D / 2, contact: D / 2 };
}
/**
 * A rod's law (SI) from its section and its solid materials: `material` { E (Pa), G (Pa) or nu, density (kg/m³),
 * yield (Pa), hardening (0..1) } for a one-material section, or the section's `layers` [{ d, material }, …] (each a
 * ring from the one before out to its d: a conductor, then its insulation). Returns the law and the contact radius.
 */
export function rodLawOf(section, material) {
    const layers = section.layers ?? [{ ...section, material }];
    let A = 0, rho = 0, EA = 0, EI1 = 0, EI2 = 0, GJ = 0, inner = 0, outer = 0, contact = 0;
    let first = null; // the layer that yields first in bending, and its curvature then
    const y = { strain: Infinity, curvature: [Infinity, Infinity], twist: Infinity };
    let hardening = 0;
    for (const L of layers) {
        const m = L.material, g = sectionGeometry(L, inner), E = m.E, G = m.G ?? E / (2 * (1 + (m.nu ?? 0.3)));
        A += g.A;
        rho += m.density * g.A;
        EA += E * g.A;
        EI1 += E * g.I1;
        EI2 += E * g.I2;
        GJ += G * g.J;
        outer = Math.max(outer, g.outer);
        contact = Math.max(contact, g.contact);
        if (m.yield !== undefined) {
            // The curvature at which its outer fibre yields, about d1 and about d2.
            const k1 = m.yield / (E * g.c1), k2 = m.yield / (E * g.c2);
            if (Math.min(k1, k2) < Math.min(y.curvature[0], y.curvature[1]))
                first = m;
            y.curvature = [Math.min(y.curvature[0], k1), Math.min(y.curvature[1], k2)];
            y.strain = Math.min(y.strain, m.yield / E);
            // Twist: von Mises's shear yield σy / √3 at the outer fibre.
            y.twist = Math.min(y.twist, m.yield / Math.sqrt(3) / (G * g.ct));
        }
        if (L.d !== undefined && L.wall === undefined)
            inner = L.d;
    }
    if (first)
        hardening = first.hardening ?? 0;
    const law = { density: rho, stretch: EA, bend: [EI1, EI2], twist: GJ, ...(first ? { yield: y, hardening } : {}) };
    return { law, radius: contact, outer, area: A };
}
/** A law's checks (SI). Returns an error or null. */
export function rodLawError(law) {
    if (!(law && typeof law === 'object'))
        return 'a rod law is { density (kg/m), stretch (N), bend (N·m²), twist (N·m²) }';
    if (!(Number.isFinite(law.density) && law.density > 0))
        return 'a rod law\'s density is its mass per length, kg/m, above 0';
    const e = curveError(law.stretch);
    if (e)
        return `a rod law's stretch: ${e.replace(/N\/m/g, 'N')}`;
    const bend = Array.isArray(law.bend) ? law.bend : [law.bend ?? 0, law.bend ?? 0];
    if (!(bend.length === 2 && bend.every(b => Number.isFinite(b) && b >= 0)))
        return 'a rod law\'s bend is EI (N·m²), one number or [about d1, about d2], 0 or more';
    if (law.twist !== undefined && !(Number.isFinite(law.twist) && law.twist >= 0))
        return 'a rod law\'s twist is GJ (N·m²), 0 or more';
    if (law.yield !== undefined) {
        for (const k of Object.keys(law.yield))
            if (!['strain', 'curvature', 'twist'].includes(k))
                return `a rod law's yield has strain, curvature (1/m) and twist (rad/m), not ${k}`;
        for (const k of ['strain', 'curvature', 'twist']) {
            const v = law.yield[k], ok = v === undefined || (k === 'curvature' && Array.isArray(v) ? v.length === 2 && v.every(c => c > 0) : v > 0);
            if (!ok)
                return `a rod law's yield ${k} is above 0${k === 'curvature' ? ' (one, or [about d1, about d2])' : ''}`;
        }
    }
    if (law.hardening !== undefined && !(law.hardening >= 0 && law.hardening < 1))
        return 'a rod law\'s hardening is the slope past yield over the elastic slope, 0 to below 1';
    return null;
}
// ---- quaternions [x, y, z, w] in flat arrays ------------------------------------------------------------------------
/** a ⊗ b into o (all [x, y, z, w]). */
function qmul(ax, ay, az, aw, bx, by, bz, bw, o, k) {
    o[k] = aw * bx + ax * bw + ay * bz - az * by;
    o[k + 1] = aw * by - ax * bz + ay * bw + az * bx;
    o[k + 2] = aw * bz + ax * by - ay * bx + az * bw;
    o[k + 3] = aw * bw - ax * bx - ay * by - az * bz;
}
const T4 = new Float64Array(8);
/** The quaternion turning unit a onto unit b by the shortest way, into o at k. */
function fromTo(a, b, o, k) {
    const c = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    let x = a[1] * b[2] - a[2] * b[1], y = a[2] * b[0] - a[0] * b[2], z = a[0] * b[1] - a[1] * b[0], w = 1 + c;
    if (w < 1e-12) {
        // Opposite: a half turn about any axis normal to a.
        const t = Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
        x = a[1] * t[2] - a[2] * t[1];
        y = a[2] * t[0] - a[0] * t[2];
        z = a[0] * t[1] - a[1] * t[0];
        w = 0;
    }
    const l = Math.hypot(x, y, z, w);
    o[k] = x / l;
    o[k + 1] = y / l;
    o[k + 2] = z / l;
    o[k + 3] = w / l;
}
/** d_axis (0: d1, 1: d2, 2: d3) of quaternion q at k, into o. */
export function director(q, k, axis, o) {
    const x = q[k], y = q[k + 1], z = q[k + 2], w = q[k + 3];
    if (axis === 0) {
        o[0] = 1 - 2 * (y * y + z * z);
        o[1] = 2 * (x * y + w * z);
        o[2] = 2 * (x * z - w * y);
    }
    else if (axis === 1) {
        o[0] = 2 * (x * y - w * z);
        o[1] = 1 - 2 * (x * x + z * z);
        o[2] = 2 * (y * z + w * x);
    }
    else {
        o[0] = 2 * (x * z + w * y);
        o[1] = 2 * (y * z - w * x);
        o[2] = 1 - 2 * (x * x + y * y);
    }
    return o;
}
/**
 * The material frames of a polyline: each edge's quaternion, its d3 along the edge, its d1 `up` projected normal to
 * the first edge (else any normal), carried along the strand by parallel transport (no twist about it).
 */
function frames(P, n0, n1, up, q, e0) {
    const t = [0, 0, 0], tp = [0, 0, 0], d1 = [0, 0, 0];
    for (let i = n0, e = e0; i + 1 < n1; i++, e++) {
        const o = 3 * i;
        t[0] = P[o + 3] - P[o];
        t[1] = P[o + 4] - P[o + 1];
        t[2] = P[o + 5] - P[o + 2];
        const l = Math.hypot(t[0], t[1], t[2]) || 1;
        t[0] /= l;
        t[1] /= l;
        t[2] /= l;
        if (e === e0) {
            // q0 turns z onto t, then about t so that its d1 is `up` projected.
            fromTo([0, 0, 1], t, q, 4 * e);
            let u = up ?? (Math.abs(t[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]);
            const dn = u[0] * t[0] + u[1] * t[1] + u[2] * t[2];
            u = [u[0] - dn * t[0], u[1] - dn * t[1], u[2] - dn * t[2]];
            const ul = Math.hypot(u[0], u[1], u[2]);
            if (ul > 1e-9) {
                director(q, 4 * e, 0, d1);
                const ux = u[0] / ul, uy = u[1] / ul, uz = u[2] / ul;
                const c = d1[0] * ux + d1[1] * uy + d1[2] * uz, s = (d1[1] * uz - d1[2] * uy) * t[0] + (d1[2] * ux - d1[0] * uz) * t[1] + (d1[0] * uy - d1[1] * ux) * t[2];
                const ang = Math.atan2(s, c), hs = Math.sin(ang / 2), hc = Math.cos(ang / 2);
                const qx = q[4 * e], qy = q[4 * e + 1], qz = q[4 * e + 2], qw = q[4 * e + 3];
                qmul(t[0] * hs, t[1] * hs, t[2] * hs, hc, qx, qy, qz, qw, q, 4 * e);
            }
        }
        else {
            fromTo(tp, t, T4, 0);
            qmul(T4[0], T4[1], T4[2], T4[3], q[4 * e - 4], q[4 * e - 3], q[4 * e - 2], q[4 * e - 1], q, 4 * e);
            const l2 = Math.hypot(q[4 * e], q[4 * e + 1], q[4 * e + 2], q[4 * e + 3]);
            for (let k = 0; k < 4; k++)
                q[4 * e + k] /= l2;
        }
        tp[0] = t[0];
        tp[1] = t[1];
        tp[2] = t[2];
    }
}
// ---- building a set --------------------------------------------------------------------------------------------------
/** A rod spec's strands as point lists (metres). */
export function rodStrands(rod) {
    return rod.strands;
}
/** How many nodes a rod spec has. */
export function rodNodeCount(rod) {
    return rod.strands.reduce((n, s) => n + s.length, 0);
}
/** A rod spec's law and contact radius: its `law`, or one made from its section and material(s). */
export function rodLawOfSpec(rod) {
    if (rod.law)
        return { law: rod.law, radius: rod.section ? sectionGeometry(rod.section.layers ? rod.section.layers[rod.section.layers.length - 1] : rod.section).contact : null };
    return rodLawOf(rod.section, rod.material);
}
/** Fill a rod set: its nodes (set.x, set.w), its edges' frames and its pairs. `add(x, y, z)` adds a particle. */
export function buildRod(set, spec, add) {
    const R = spec.rod, { law, radius } = rodLawOfSpec(R);
    const strands = R.strands, rest = R.rest ?? strands;
    const nS = strands.length, start = new Int32Array(nS + 1);
    for (let s = 0; s < nS; s++) {
        start[s] = set.count;
        for (const q of strands[s])
            add(q[0], q[1], q[2]);
    }
    start[nS] = set.count;
    const n = set.count, P = Float64Array.from(rest.flat(2)), X = set.x;
    // A pinned node (any node of a strand, its middle too: where a force drag let it go with Shift) starts at its point
    // and is held still there, as a released `grab { pin }` holds it; its frames are taken where it starts.
    for (const pin of R.pins ?? []) {
        if (!(Number.isInteger(pin.node) && pin.node >= 0 && pin.node < n))
            throw Error(`rod pin: no node ${pin.node}`);
        if (pin.at)
            for (let d = 0; d < 3; d++)
                X[3 * pin.node + d] = pin.at[d];
    }
    let nE = 0, nP = 0;
    for (let s = 0; s < nS; s++) {
        const k = start[s + 1] - start[s];
        nE += Math.max(0, k - 1);
        nP += Math.max(0, k - 2);
    }
    const ea = new Int32Array(nE), l0 = new Float64Array(nE), q = new Float64Array(4 * nE), qr = new Float64Array(4 * nE), strandOf = new Int32Array(nE);
    const pe = new Int32Array(nP), O0 = new Float64Array(4 * nP), ell = new Float64Array(nP);
    const [EI1, EI2] = Array.isArray(law.bend) ? law.bend : [law.bend ?? 0, law.bend ?? 0], GJ = law.twist ?? 0;
    const mass = new Float64Array(n), wq = new Float64Array(nE);
    // `up`: one for every strand, or one per strand (null: the strand's default).
    const perStrand = Array.isArray(R.up) && typeof R.up[0] !== 'number', upOf = s => (perStrand ? R.up[s] : R.up) ?? null;
    let e = 0, pp = 0, spacing = Infinity;
    for (let s = 0; s < nS; s++) {
        const a = start[s], b = start[s + 1], e0 = e;
        frames(P, a, b, upOf(s), qr, e0);
        frames(X, a, b, upOf(s), q, e0);
        for (let i = a; i + 1 < b; i++, e++) {
            ea[e] = i;
            strandOf[e] = s;
            const l = Math.hypot(P[3 * i + 3] - P[3 * i], P[3 * i + 4] - P[3 * i + 1], P[3 * i + 5] - P[3 * i + 2]);
            l0[e] = l;
            spacing = Math.min(spacing, l || Infinity);
            mass[i] += law.density * l / 2;
            mass[i + 1] += law.density * l / 2;
            // An edge turns as a stick of its length about every axis (its twist's own inertia is smaller; the statics
            // do not depend on it): I = m l² / 12, and a quaternion's generalized inverse mass is 1 / (4 I).
            const I = Math.max(law.density * l * l * l / 12, 1e-18);
            wq[e] = 1 / (4 * I);
        }
        for (let k = e0; k + 1 < e; k++, pp++) {
            pe[pp] = k;
            // The rest rotation from one edge's frame to the next: Ω0 = q̄0 q1 (a whole quaternion: its sign is kept
            // nearest to the identity).
            const o0 = 4 * k, o1 = 4 * (k + 1);
            qmul(-qr[o0], -qr[o0 + 1], -qr[o0 + 2], qr[o0 + 3], qr[o1], qr[o1 + 1], qr[o1 + 2], qr[o1 + 3], O0, 4 * pp);
            if (O0[4 * pp + 3] < 0)
                for (let c = 0; c < 4; c++)
                    O0[4 * pp + c] = -O0[4 * pp + c];
            ell[pp] = (l0[k] + l0[k + 1]) / 2;
        }
    }
    const K = new Float64Array(3 * nP);
    for (let k = 0; k < nP; k++) {
        K[3 * k] = 4 * EI1 / ell[k];
        K[3 * k + 1] = 4 * EI2 / ell[k];
        K[3 * k + 2] = 4 * GJ / ell[k];
    }
    for (let i = 0; i < n; i++)
        set.w[i] = mass[i] > 0 ? 1 / mass[i] : 0;
    const attach = (R.attach ?? []).map(a => ({ ...a, state: a.hold === 'insert' ? 'inserted' : 'held', s: null, force: [0, 0, 0] }));
    const held = new Uint8Array(n), clampHead = new Int32Array(nS).fill(-1), clampTail = new Int32Array(nS).fill(-1);
    const yc0 = law.yield ?? {}, ycv = Array.isArray(yc0.curvature) ? yc0.curvature : [yc0.curvature ?? Infinity, yc0.curvature ?? Infinity];
    attach.forEach((a, k) => {
        if (a.hold !== 'insert')
            held[a.node] = 1;
        const end = nodeEdge(start, a.node);
        a.inner = end.inner;
        a.endEdge = end.e;
        a.atHead = a.node < end.inner;
        if (a.hold === 'solder' || a.hold === 'crimp') {
            // A clamp: the joint's frame against the end edge's, a bend and a twist over half an edge (its rest: the rod
            // leaves the joint along the axis, untwisted from where it starts), so the joint is at the node itself.
            a.edge = end.e;
            a.head = a.node < end.inner;
            (a.head ? clampHead : clampTail)[end.s] = k;
            const l = l0[end.e] / 2;
            a.K = [4 * EI1 / l, 4 * EI2 / l, 4 * GJ / l];
            a.O0 = [0, 0, 0, 1];
            a.lam = [0, 0, 0];
            a.ky = [ycv[0], ycv[1]];
            a.ty = yc0.twist ?? Infinity;
            a.half = l / 2;
            a.qc = [0, 0, 0, 1];
            a.qLocal = null;
        }
    });
    for (const pin of R.pins ?? []) {
        held[pin.node] = 1;
        set.w[pin.node] = 0;
    }
    const curve = tensionCurve(law.stretch), y = law.yield ?? {}, yc = Array.isArray(y.curvature) ? y.curvature : [y.curvature ?? Infinity, y.curvature ?? Infinity];
    const load = new Float64Array(3 * n);
    for (const l of R.loads ?? [])
        for (const i of l.nodes)
            for (let d = 0; d < 3; d++)
                load[3 * i + d] += l.force[d];
    set.spacing = Number.isFinite(spacing) ? spacing : spec.radius;
    set.rod = {
        // A ribbon's half width across d1 (its section's w): what a cloth meets it as (sim-cloth.js rodSegments).
        law, radius: spec.radius ?? radius, halfWidth: R.section?.w !== undefined ? R.section.w / 2 : 0, start, nS, nE, nP, ea, l0, q, qPrev: new Float64Array(4 * nE), om: new Float64Array(3 * nE), wq, strandOf,
        pe, O0, ell, K, mass, curve,
        // The current yields (they grow with hardening) and the plastic history, per pair and per edge.
        ky1: new Float64Array(nP).fill(yc[0]), ky2: new Float64Array(nP).fill(yc[1]), ty: new Float64Array(nP).fill(y.twist ?? Infinity), ey: new Float64Array(nE).fill(y.strain ?? Infinity),
        hard: law.hardening ?? 0, plastic: law.yield !== undefined,
        lamS: new Float64Array(3 * nE), lamB: new Float64Array(3 * nP), attach, held, clampHead, clampTail, load,
        normal: new Float64Array(3 * n), touch: new Int32Array(n).fill(-2), vPrev: new Float64Array(3 * n), skip: skipBodies(attach, start, P, set.count),
        // A node on a body: the normal its direct solve holds it along (zero: none), the strand's constraints' push on it (fv:
        // Jᵀλ, m / kg), where the sub-step predicted it, and a probe's scratch (contactInSolve).
        cn: new Float64Array(3 * n), fv: new Float64Array(3 * n), pPred: new Float64Array(3 * n), probe: new Float64Array(3 * n), probeN: new Float64Array(3 * n),
        limited: false, ratio: new Float64Array(n),
    };
    for (let i = 0; i < n; i++) {
        set.s[i] = 0;
        set.tag[i] = -2;
    }
}
/**
 * The body each node near a held end does not collide with: the body the end is held on, for the nodes within a
 * socket's depth (or two diameters) and two spacings of the end. A lead leaves its part's body from inside it, and a
 * lead in a socket is inside the board.
 */
function skipBodies(attach, start, P, n) {
    const skip = new Array(n).fill(null);
    for (const a of attach) {
        if (a.body === undefined)
            continue;
        const end = nodeEdge(start, a.node), step = end.inner > a.node ? 1 : -1, o = 3 * a.node;
        const reach = (a.depth ?? 0) + 2 * Math.hypot(P[3 * end.inner] - P[o], P[3 * end.inner + 1] - P[o + 1], P[3 * end.inner + 2] - P[o + 2]);
        for (let i = a.node; i >= 0 && i < n; i += step) {
            if (Math.hypot(P[3 * i] - P[o], P[3 * i + 1] - P[o + 1], P[3 * i + 2] - P[o + 2]) > reach + 1e-12)
                break;
            skip[i] = a.body;
            if (i === start[end.s] + (step > 0 ? start[end.s + 1] - start[end.s] - 1 : 0))
                break;
        }
    }
    return skip;
}
/** The edge at an end node and the node inward of it (a strand's first or last node). */
function nodeEdge(start, node) {
    for (let s = 0; s + 1 < start.length; s++) {
        const a = start[s], b = start[s + 1];
        if (node === a)
            return { e: a - s, inner: a + 1, s };
        if (node === b - 1)
            return { e: b - 2 - s, inner: b - 2, s };
    }
    throw Error(`rod node ${node} is not the end of a strand`);
}
// ---- the posed attachment targets -----------------------------------------------------------------------------------
const rotv = (q, v, o) => { const x = v[0], y = v[1], z = v[2], tx = 2 * (q[1] * z - q[2] * y), ty = 2 * (q[2] * x - q[0] * z), tz = 2 * (q[0] * y - q[1] * x); o[0] = x + q[3] * tx + q[1] * tz - q[2] * ty; o[1] = y + q[3] * ty + q[2] * tx - q[0] * tz; o[2] = z + q[3] * tz + q[0] * ty - q[1] * tx; return o; };
/** An attachment's point and axis in the world now: the body's pose applied, or as given. */
function posed(a, bodies, pt, ax) {
    const b = a.body !== undefined ? bodies.find(x => x.id === a.body) : null;
    if (a.body !== undefined && !b)
        throw Error(`a rod's end is held on body ${a.body}, which the step was not given`);
    if (b) {
        rotv(b.q, a.at, pt);
        pt[0] += b.p[0];
        pt[1] += b.p[1];
        pt[2] += b.p[2];
        rotv(b.q, a.axis ?? [0, 0, 1], ax);
    }
    else {
        pt[0] = a.at[0];
        pt[1] = a.at[1];
        pt[2] = a.at[2];
        const v = a.axis ?? [0, 0, 1];
        ax[0] = v[0];
        ax[1] = v[1];
        ax[2] = v[2];
    }
    const l = Math.hypot(ax[0], ax[1], ax[2]) || 1;
    ax[0] /= l;
    ax[1] /= l;
    ax[2] /= l;
}
// ---- stepping --------------------------------------------------------------------------------------------------------
const PT = [0, 0, 0], AX = [0, 0, 0], D3 = [0, 0, 0], hit6 = [0, 0, 0, 0, 0, 0];
/**
 * Advance a rod set by `total` seconds. `env`: { gravity, bodies (posed: what it collides with), anchors (posed, with
 * `id`: the bodies its ends are held on; absent, `bodies`), sets ([{ id, set }]: the cloths and rods it names) }. `pushOut` and `boxOf` as for a cloth. Returns the sub-steps taken.
 */
export function stepRod(set, total, env, pushOut, boxOf) {
    const { spec, x, v, p, w } = set, R = set.rod, g = env.gravity ?? [0, 0, -9.81], n = set.count, r = R.radius;
    let vmax = 1e-9;
    for (let i = 0; i < 3 * n; i += 3)
        vmax = Math.max(vmax, Math.sqrt(v[i] * v[i] + v[i + 1] * v[i + 1] + v[i + 2] * v[i + 2]));
    // The direct solve is stable at any step, so the sub-steps are for accuracy and contact (a static answer is within
    // about 1 % at 8 a 240 Hz step and 0.2 % at 64): each is the step's base (the step over its whole number of
    // ROD_SUBSTEP), halved while a node would move more than half its spacing in it at its speed then, down to an
    // eighth of the base (subStep). Times, not counts a step. A force read from the multipliers where a contact holds
    // the rod off its constraints (a ribbon pressed on a shell by the end its socket holds) goes as 1 / h²: at 8
    // sub-steps a step a socket read 10 N at 1200 Hz where it read 0.2 N at 240 Hz, and let the lead out. And sub-steps
    // chosen at a step's start stayed 5 times as long at 240 Hz as at 1200 Hz while a ribbon sprang. `substeps` (a count
    // a step: a head of hair's guides take 1) and `max_substeps` count them instead.
    const fixed = spec.rod.substeps !== undefined, cap = spec.rod.max_substeps ?? Infinity, base = total / Math.max(1, Math.ceil(total / ROD_SUBSTEP - 1e-9));
    const want = fixed ? Math.max(Math.ceil(2 * total * vmax / set.spacing), spec.rod.substeps) : 0, sub = fixed ? Math.min(cap === Infinity ? MAX_ROD_SUBSTEPS : cap, want) : 0;
    R.limited = fixed && want > sub;
    const iters = spec.iterations ?? 2, damp = spec.damping ?? 0, friction = spec.friction ?? 0.3, ground = spec.ground !== false;
    const bodies = env.bodies ?? [], anchors = env.anchors ?? bodies, reach = vmax * total + 2 * r;
    const near = nearBodies(bodies, x, n, reach, boxOf, set.nearKept ??= new WeakMap());
    // Deformable colliders this step: the cloths' triangles and the rods' segments it names, where they are now.
    const cloths = [], rods = [];
    for (const o of env.sets ?? []) {
        if (o.set === set)
            continue;
        if (o.set.cloth)
            cloths.push({ m: liveTriangles(o.set), r: r + o.set.spec.radius });
        else if (o.set.rod)
            rods.push(o.set);
    }
    // The segment pairs within what their nodes may go this step (segmentMoves); a node that goes farther in a sub-step
    // (a ribbon whipping as it starts) takes the step back to every pair whose spheres are within reach.
    let bounded = R.stepped && !set.grab && (spec.rod.strand_contact !== false || rods.length > 0), pairs = segmentPairs(set, rods, reach, total, bounded);
    const xs = (R.xStep ??= new Float64Array(3 * n)), went = (R.went ??= new Float64Array(n)), far = (R.far ??= new Float64Array(n));
    xs.set(x.subarray(0, 3 * n));
    far.fill(0);
    const without = new Map(), nearWithout = id => { let l = without.get(id); if (!l) without.set(id, l = near.filter(nb => nb.b.id !== id)); return l; };
    R.vPrev.set(v.subarray(0, 3 * n));
    const { q, qPrev, om, load, held, attach } = R;
    for (const a of attach)
        a.force[0] = a.force[1] = a.force[2] = 0;
    // The contacts' impulses on the bodies this step, per body of `bodies`: [jx jy jz, mx my mz] about the body's origin.
    const acc = R.contact ??= { time: 0, J: null };
    if (!acc.J || acc.J.length !== 6 * bodies.length)
        acc.J = new Float64Array(6 * bodies.length);
    acc.J.fill(0);
    acc.time = total;
    R.bodiesNow = bodies;
    const grab = set.grab;
    // In eighths of the base: a sub-step of 8, 4, 2 or 1 of them begins where a whole number of its own lengths have gone.
    const units = fixed ? sub : 8 * Math.round(total / base), least = cap === Infinity ? 1 : Math.ceil(units / cap);
    let taken = 0, h = total / units;
    for (let done = 0, len = 1; done < units; done += len, taken++) {
        len = fixed ? 1 : subStep(set, total / units, done, least);
        if (len < 0) {
            R.limited = true;
            len = -len;
        }
        h = fixed ? total / units : len === 8 ? base : len * base / 8;
        // Predict: the nodes under gravity, loads and damping; the edges' frames by their turn rates.
        for (let i = 0; i < n; i++) {
            const o = 3 * i;
            if (w[i] === 0 || held[i]) {
                p[o] = x[o];
                p[o + 1] = x[o + 1];
                p[o + 2] = x[o + 2];
                continue;
            }
            for (let d = 0; d < 3; d++) {
                v[o + d] = (v[o + d] + (g[d] + load[o + d] * w[i]) * h) / (1 + damp * h);
                p[o + d] = x[o + d] + v[o + d] * h;
            }
        }
        qPrev.set(q);
        for (let e = 0; e < R.nE; e++) {
            const o = 4 * e, k = 3 * e, f = 1 / (1 + damp * h);
            om[k] *= f;
            om[k + 1] *= f;
            om[k + 2] *= f;
            qmul(om[k], om[k + 1], om[k + 2], 0, q[o], q[o + 1], q[o + 2], q[o + 3], T4, 0);
            for (let c = 0; c < 4; c++)
                q[o + c] += 0.5 * h * T4[c];
            normalize(q, o);
        }
        // The held ends where their bodies are now; an edge both of whose nodes are held is held too, its frame turned
        // onto it (it carries no stretch of its own: its length is where its nodes are).
        for (const a of attach)
            placeHeld(set, a, anchors, p, q);
        alignHeldEdges(R, p);
        R.lamS.fill(0);
        R.lamB.fill(0);
        (R.dB ??= new Float64Array(3 * R.nE)).fill(0);
        R.touch.fill(-2);
        if (grab) {
            grab.lam = [0, 0, 0];
            grab.applied = [0, 0, 0];
        }
        for (const a of attach) {
            if (a.lam)
                a.lam[0] = a.lam[1] = a.lam[2] = 0;
        }
        const h2 = h * h;
        R.hNow = h;
        R.pPred.set(p.subarray(0, 3 * n));
        for (let it = 0; it < iters; it++) {
            solveDirect(R, p, w, h2);
            if (grab)
                solveGrab(grab, p, w, h2);
            for (let i = 0; i < n; i++) {
                if (!w[i] || held[i]) {
                    R.cn[3 * i] = R.cn[3 * i + 1] = R.cn[3 * i + 2] = 0;
                    continue;
                }
                const nb = R.skip[i] === null ? near : nearWithout(R.skip[i]);
                const t = collideParticle(spec, p, x, i, nb, friction, ground, r, pushOut, R.normal);
                if (t !== -2)
                    R.touch[i] = t;
                contactInSolve(set, i, t, nb, friction, ground, pushOut, it === iters - 1);
                for (const c of cloths)
                    if (pushOutOfTriangles(c.m, PT_of(p, i, lp), PT_of(x, i, lx), c.r, hit6)) {
                        p[3 * i] = lp[0];
                        p[3 * i + 1] = lp[1];
                        p[3 * i + 2] = lp[2];
                        R.touch[i] = -3;
                    }
            }
            if (bounded && !withinMoves(R, n, p, xs, total, far)) {
                pairs = segmentPairs(set, rods, reach, total, false, xs);
                bounded = false;
            }
            for (let k = 0; k < SEGMENT_PASSES; k++)
                solveSegments(set, pairs, rods, friction);
        }
        for (let i = 0; i < n; i++) {
            const o = 3 * i;
            for (let d = 0; d < 3; d++) {
                v[o + d] = (p[o + d] - x[o + d]) / h;
                x[o + d] = p[o + d];
            }
            set.age[i] += h;
            // How far each node goes from the step's start, at most, over its sub-steps: what the next step allows it.
            const gone = (x[o] - xs[o]) ** 2 + (x[o + 1] - xs[o + 1]) ** 2 + (x[o + 2] - xs[o + 2]) ** 2;
            if (gone > far[i])
                far[i] = gone;
        }
        // The edges' turn rates: ω = 2 Im(q q̄prev) / h.
        for (let e = 0; e < R.nE; e++) {
            const o = 4 * e;
            qmul(q[o], q[o + 1], q[o + 2], q[o + 3], -qPrev[o], -qPrev[o + 1], -qPrev[o + 2], qPrev[o + 3], T4, 0);
            const sg = T4[3] < 0 ? -1 : 1;
            om[3 * e] = 2 * sg * T4[0] / h;
            om[3 * e + 1] = 2 * sg * T4[1] / h;
            om[3 * e + 2] = 2 * sg * T4[2] / h;
        }
        holdForces(set, attach, h2, h / total);
        if (R.plastic)
            yieldStep(R, h * h);
        set.t += h;
    }
    // A node's move remembers its bursts (a tenth less each step): a ribbon that buzzes every few steps keeps its pairs.
    for (let i = 0; i < n; i++)
        went[i] = Math.max(Math.sqrt(far[i]), 0.9 * went[i]);
    R.stepped = true;
    // The bodies are this step's: no state, and a save holds none of the engine's bodies.
    R.bodiesNow = null;
    pulledOut(R, total);
    rodRatios(set);
    return taken;
}
/**
 * A rod's next sub-step, in eighths of its step's base (`unit`, s): 8 halved until no node moves more than half the
 * set's spacing in it at its speed now, to no fewer than `least`, and to one that begins where a whole number of its
 * own lengths have gone (`done`), so the sub-steps fill the step exactly. Negative when `least` kept it longer than its
 * speeds ask (the set is `limited`). Halves of one base, so a scene at 240 Hz and one at 1200 Hz take the same
 * sub-steps at the same speeds.
 */
function subStep(set, unit, done, least) {
    const v = set.v;
    let vmax = 0;
    for (let i = 0; i < 3 * set.count; i += 3)
        vmax = Math.max(vmax, v[i] * v[i] + v[i + 1] * v[i + 1] + v[i + 2] * v[i + 2]);
    const fit = set.spacing / (2 * Math.sqrt(vmax) * unit || 1e-30);
    let len = 8;
    while (len > least && (len > fit || done % len))
        len /= 2;
    while (done % len)
        len /= 2;
    return len > fit * (1 + 1e-9) && len > 1 ? -len : len;
}
/** The fastest a lead pulled out harder than its retention is drawn out (m/s): 0.5 mm a 240 Hz step. */
export const SLIP_SPEED = 0.12;
/** The time a socket's pull is averaged over before it is held against its retention (s): a 240 Hz step. */
const RETAIN_S = 1 / 240;
/**
 * After a step of dt: each lead's pull added up over RETAIN_S of time (a snap's first sub-steps are not a pull), and at
 * its end, a lead the rod pulled out harder than its retention over it is drawn out by the excess, at most SLIP_SPEED
 * (quasi-static friction: it comes out until the pull is the retention), and out of the mouth it is released; pushed in
 * harder than its retention, it goes in the same way, no deeper than the socket. A lead just seated (seatRod) is pressed
 * in toward its seat until it is there or the rod resists it harder than its retention. Times,
 * not steps: averaged over a step and drawn out 0.5 mm a step, a lead at 1200 Hz met a snap 5 times as short and came
 * out 5 times as fast.
 */
function pulledOut(R, dt) {
    for (const a of R.attach) {
        // A part's lead held in its seat slides with the part (the engine's seatParts), not on its own.
        if (a.hold !== 'insert' || a.state !== 'inserted' || a.governed)
            continue;
        a.impulse = (a.impulse ?? 0) + (a.force[0] * a.ax[0] + a.force[1] * a.ax[1] + a.force[2] * a.ax[2]) * dt;
        a.over = (a.over ?? 0) + dt;
        if (a.over >= RETAIN_S * (1 - 1e-9)) {
            const pull = a.impulse / a.over, span = a.over;
            a.impulse = a.over = 0;
            // Slipping: held at its retention, not by its stiffness (pulled out, or pushed in, harder than it holds).
            a.slipping = Math.abs(pull) > a.retention;
            if (a.slipping && a.seat !== undefined) {
                // A press the rod resists ends where it got to: the lead stays as deep as it went.
                delete a.seat;
                a.slipping = false;
            }
            if (a.slipping) {
                a.s = Math.min(a.depth, a.s - Math.sign(pull) * Math.min(1, (Math.abs(pull) / Math.max(a.retention, 1e-9) - 1) * 0.1) * SLIP_SPEED * span);
                if (a.s < 0) {
                    a.state = 'released';
                    R.held[a.node] = R.held[a.inner] = 0;
                    continue;
                }
            }
        }
        // Seated while the world runs: pressed in to its seat, at the speed a lead slips (a press, not a jump).
        if (a.seat !== undefined && a.s !== null) {
            a.s = Math.min(a.seat, a.s + SLIP_SPEED * dt);
            if (a.s >= a.seat)
                delete a.seat;
        }
    }
}
/** How far out of its surface a node held on a body is still on it, over its radius: the probe's margin. */
const PROBE = 0.1;
/**
 * After an iteration's contacts with the bodies, node i's contact in its strand's direct solve: a node a body, the
 * ground or a wall pushed out (`touched`, collideParticle's) in a sub-step's `last` iteration is held along that normal
 * in the next solves (not in the set's first START_S: a strand drawn off its holds moves tens of millimetres in its
 * first solve, and a node held along the normal of where that put it was flung at 200 m/s), and one held is kept while it is within PROBE of its radius of the surface (put back on it) and the contact pushes: its push over
 * the sub-step, n · (p − p̃) − w n · Jᵀλ (m), the bodies' push less the strand's pull off the surface, is not negative.
 * Its friction is Coulomb's at that push. Outside the solve, the solve moved a node pressed on a shell into it each
 * iteration (a ribbon whose socket points 137° off it, 2.4 mm) and the push put it back, so the node between them ended
 * each sub-step tenths of a millimetre off its constraints, at any sub-step length: that residual over h is a speed, and
 * the 71 exocortex ribbons buzzed at 4 m/s (2026-11-05).
 */
function contactInSolve(set, i, touched, near, mu, ground, pushOut, last) {
    const R = set.rod, p = set.p, cn = R.cn, o = 3 * i, r = R.radius;
    const on = cn[o] !== 0 || cn[o + 1] !== 0 || cn[o + 2] !== 0;
    if (touched >= -1 && (on || last && set.t >= START_S)) {
        cn[o] = R.normal[o];
        cn[o + 1] = R.normal[o + 1];
        cn[o + 2] = R.normal[o + 2];
    }
    else if (on) {
        const pr = R.probe, pn = R.probeN;
        pr[o] = p[o];
        pr[o + 1] = p[o + 1];
        pr[o + 2] = p[o + 2];
        const t = collideParticle(set.spec, pr, set.x, i, near, 0, ground, r * (1 + PROBE), pushOut, pn);
        if (t === -2) {
            cn[o] = cn[o + 1] = cn[o + 2] = 0;
            return;
        }
        for (let d = 0; d < 3; d++) {
            p[o + d] = pr[o + d] - pn[o + d] * PROBE * r;
            cn[o + d] = pn[o + d];
        }
        R.touch[i] = t;
    }
    else
        return;
    const pp = R.pPred, f = R.fv, w = set.w[i];
    const push = (p[o] - pp[o] - w * f[o]) * cn[o] + (p[o + 1] - pp[o + 1] - w * f[o + 1]) * cn[o + 1] + (p[o + 2] - pp[o + 2] - w * f[o + 2]) * cn[o + 2];
    if (push < 0) {
        cn[o] = cn[o + 1] = cn[o + 2] = 0;
        return;
    }
    if (mu)
        coulomb(p, set.x, o, cn[o], cn[o + 1], cn[o + 2], push, mu);
    // The body's share: the node took m · push / h along the normal this sub-step, so the body takes its opposite, at the
    // point of contact (the node less its radius along the normal).
    const bi = R.touch[i], b = last && bi >= 0 ? R.bodiesNow?.[bi] : undefined;
    if (b && R.contact.J) {
        const j = -R.mass[i] * push / R.hNow, jx = j * cn[o], jy = j * cn[o + 1], jz = j * cn[o + 2], J = R.contact.J, k = 6 * bi;
        const cx = p[o] - cn[o] * r - b.p[0], cy = p[o + 1] - cn[o + 1] * r - b.p[1], cz = p[o + 2] - cn[o + 2] * r - b.p[2];
        J[k] += jx;
        J[k + 1] += jy;
        J[k + 2] += jz;
        J[k + 3] += cy * jz - cz * jy;
        J[k + 4] += cz * jx - cx * jz;
        J[k + 5] += cx * jy - cy * jx;
    }
}
const lp = [0, 0, 0], lx = [0, 0, 0];
const PT_of = (P, i, o) => { o[0] = P[3 * i]; o[1] = P[3 * i + 1]; o[2] = P[3 * i + 2]; return o; };
function normalize(q, o) {
    // Not Math.hypot: it guards against overflow a unit quaternion cannot reach, at several times the cost.
    const l2 = q[o] * q[o] + q[o + 1] * q[o + 1] + q[o + 2] * q[o + 2] + q[o + 3] * q[o + 3], f = l2 > 0 ? 1 / Math.sqrt(l2) : 1;
    q[o] *= f;
    q[o + 1] *= f;
    q[o + 2] *= f;
    q[o + 3] *= f;
}
/** Each edge whose two nodes are held: marked, and its frame turned (the shortest way) so its d3 lies along it. */
function alignHeldEdges(R, p) {
    const { ea, held, q } = R, eh = R.edgeHeld ??= new Uint8Array(R.nE), t = [0, 0, 0];
    for (let e = 0; e < R.nE; e++) {
        const i = ea[e];
        eh[e] = held[i] && held[i + 1] ? 1 : 0;
        if (!eh[e])
            continue;
        const o = 3 * i;
        t[0] = p[o + 3] - p[o];
        t[1] = p[o + 4] - p[o + 1];
        t[2] = p[o + 5] - p[o + 2];
        const l = Math.hypot(t[0], t[1], t[2]);
        if (l < 1e-12)
            continue;
        t[0] /= l;
        t[1] /= l;
        t[2] /= l;
        director(q, 4 * e, 2, D3);
        fromTo(D3, t, T4, 4);
        qmul(T4[4], T4[5], T4[6], T4[7], q[4 * e], q[4 * e + 1], q[4 * e + 2], q[4 * e + 3], q, 4 * e);
        normalize(q, 4 * e);
    }
}
/** A held end at its target: a pin's node; a solder's or crimp's node and its first edge (position and frame). */
function placeHeld(set, a, bodies, p, q) {
    const R = set.rod;
    if (a.hold === 'insert') {
        posed(a, bodies, PT, AX);
        a.mouth = [PT[0], PT[1], PT[2]];
        a.ax = [AX[0], AX[1], AX[2]];
        const o = 3 * a.node;
        if (a.s === null)
            a.s = Math.min(Math.max((set.x[o] - PT[0]) * AX[0] + (set.x[o + 1] - PT[1]) * AX[1] + (set.x[o + 2] - PT[2]) * AX[2], 0), a.depth);
        // Stuck: held where it is in the socket, with the node inward of it on the axis (the socket's contacts grip the
        // lead on both sides, so it is clamped there; it moves with the socket's body). Sliding or out: free.
        const stuck = a.state === 'inserted';
        R.held[a.node] = R.held[a.inner] = stuck ? 1 : 0;
        if (stuck) {
            // The node inward on the axis one rest length out from the end (above the mouth when the end is not deep).
            const i = 3 * a.inner, si = a.s - R.l0[a.endEdge];
            for (let d = 0; d < 3; d++) {
                p[o + d] = set.x[o + d] = PT[d] + AX[d] * a.s;
                p[i + d] = set.x[i + d] = PT[d] + AX[d] * si;
            }
        }
        return;
    }
    posed(a, bodies, PT, AX);
    const o = 3 * a.node;
    p[o] = PT[0];
    p[o + 1] = PT[1];
    p[o + 2] = PT[2];
    set.x[o] = PT[0];
    set.x[o + 1] = PT[1];
    set.x[o + 2] = PT[2];
    if (a.edge !== undefined) {
        // The joint's frame: the body's turn applied to the frame it took when the rod was first held (the end edge's
        // frame turned so its d3 is along the axis, pointing along the rod).
        const k = 4 * a.edge, bq = a.body !== undefined ? bodies.find(x => x.id === a.body).q : [0, 0, 0, 1];
        if (!a.qLocal) {
            const dir = a.head ? AX : [-AX[0], -AX[1], -AX[2]];
            director(q, k, 2, D3);
            fromTo(D3, dir, T4, 4);
            qmul(T4[4], T4[5], T4[6], T4[7], q[k], q[k + 1], q[k + 2], q[k + 3], T4, 0);
            // In the body's frame: q̄_body ⊗ q_joint.
            qmul(-bq[0], -bq[1], -bq[2], bq[3], T4[0], T4[1], T4[2], T4[3], T4, 4);
            a.qLocal = [T4[4], T4[5], T4[6], T4[7]];
        }
        qmul(bq[0], bq[1], bq[2], bq[3], a.qLocal[0], a.qLocal[1], a.qLocal[2], a.qLocal[3], T4, 0);
        a.qc[0] = T4[0];
        a.qc[1] = T4[1];
        a.qc[2] = T4[2];
        a.qc[3] = T4[3];
    }
}
/** The elastic Darboux difference of pair k: C (3, in the first edge's frame) of q̄0 q1 against ±Ω0, into o. */
function darbouxError(R, k, o) {
    const a = 4 * R.pe[k];
    return darboux(R.q, a, R.q, a + 4, R.O0, 4 * k, o);
}
/** C of Im(q̄a qb) against ±Ω0 (O at r), into o (o[3]: +1 or −1, the sign of Ω0 it was nearer). T4[0..3] holds q̄a qb. */
function darboux(qa, a, qb, b, O0, r, o) {
    qmul(-qa[a], -qa[a + 1], -qa[a + 2], qa[a + 3], qb[b], qb[b + 1], qb[b + 2], qb[b + 3], T4, 0);
    const mx = T4[0] - O0[r], my = T4[1] - O0[r + 1], mz = T4[2] - O0[r + 2], mw = T4[3] - O0[r + 3];
    const px = T4[0] + O0[r], py = T4[1] + O0[r + 1], pz = T4[2] + O0[r + 2], pw = T4[3] + O0[r + 3];
    if (mx * mx + my * my + mz * mz + mw * mw <= px * px + py * py + pz * pz + pw * pw) {
        o[0] = mx;
        o[1] = my;
        o[2] = mz;
        o[3] = 1;
    }
    else {
        o[0] = px;
        o[1] = py;
        o[2] = pz;
        o[3] = -1;
    }
    return o;
}
const DC = [0, 0, 0, 1], NN = new Float64Array(9);
// ---- the direct solve of a strand -----------------------------------------------------------------------------------
// A strand's constraints in order [S0, B0, S1, B1, …, S(m−1)] (S: an edge's stretch-shear, B: a pair's bend-twist; 3
// rows each). Each couples only to its neighbours within two places, so A = J W Jᵀ + α̃ is a band of half-width 8 rows,
// solved exactly by banded Cholesky (Deul, Kugelstadt, Weiler and Bender 2018, "Direct position-based solver for stiff
// rods", for a chain). Rotations are increments δθ of the edges' frames (world), δq = ½ (δθ, 0) ⊗ q.
const BW = 8;
/** Lower band of an SPD matrix, n rows: L[i * (BW + 1) + (j − i + BW)] for j in [i − BW, i]. Factored in place; then solve b. */
function bandCholesky(L, n, b) {
    const W = BW + 1;
    for (let i = 0; i < n; i++) {
        const ri = i * W - i + BW, j0 = i > BW ? i - BW : 0;
        for (let j = j0; j < i; j++) {
            const rj = j * W - j + BW;
            let s = L[ri + j];
            for (let k = j0 > j - BW ? j0 : j - BW; k < j; k++)
                s -= L[ri + k] * L[rj + k];
            L[ri + j] = s / L[rj + j];
        }
        let d = L[ri + i];
        for (let k = j0; k < i; k++)
            d -= L[ri + k] * L[ri + k];
        L[ri + i] = Math.sqrt(d > 1e-300 ? d : 1e-300);
    }
    for (let i = 0; i < n; i++) {
        const ri = i * W - i + BW;
        let s = b[i];
        for (let k = i > BW ? i - BW : 0; k < i; k++)
            s -= L[ri + k] * b[k];
        b[i] = s / L[ri + i];
    }
    for (let i = n - 1; i >= 0; i--) {
        let s = b[i];
        const top = i + BW < n - 1 ? i + BW : n - 1;
        for (let k = i + 1; k <= top; k++)
            s -= L[k * W - k + BW + i] * b[k];
        b[i] = s / L[i * W - i + BW + i];
    }
}
/** Add the 3×3 block M (row-major) at block rows (r, c), r ≥ c, into the band. */
function addBlock(L, r, c, M, scale) {
    const W = BW + 1;
    for (let a = 0; a < 3; a++)
        for (let b = 0; b < 3; b++) {
            const i = 3 * r + a, j = 3 * c + b;
            if (j > i)
                continue;
            L[i * W + (j - i + BW)] += scale * M[3 * a + b];
        }
}
const mm = (A, B, o) => { for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[3 * r + c] = A[3 * r] * B[c] + A[3 * r + 1] * B[3 + c] + A[3 * r + 2] * B[6 + c]; return o; };
const mmT = (A, B, o) => { for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[3 * r + c] = A[3 * r] * B[3 * c] + A[3 * r + 1] * B[3 * c + 1] + A[3 * r + 2] * B[3 * c + 2]; return o; };
const skew = (v, o) => { o[0] = 0; o[1] = -v[2]; o[2] = v[1]; o[3] = v[2]; o[4] = 0; o[5] = -v[0]; o[6] = -v[1]; o[7] = v[0]; o[8] = 0; return o; };
/** Rotation matrix (row-major) of quaternion q at k. */
const rotm = (q, k, o) => { const x = q[k], y = q[k + 1], z = q[k + 2], w = q[k + 3]; o[0] = 1 - 2 * (y * y + z * z); o[1] = 2 * (x * y - w * z); o[2] = 2 * (x * z + w * y); o[3] = 2 * (x * y + w * z); o[4] = 1 - 2 * (x * x + z * z); o[5] = 2 * (y * z - w * x); o[6] = 2 * (x * z - w * y); o[7] = 2 * (y * z + w * x); o[8] = 1 - 2 * (x * x + y * y); return o; };
/** The work arrays of the longest strand. */
function directScratch(R) {
    let m = 0;
    for (let s = 0; s < R.nS; s++)
        m = Math.max(m, R.start[s + 1] - R.start[s] - 1);
    const n = Math.max(1, 3 * (2 * m + 1));
    return { L: new Float64Array(n * (BW + 1)), b: new Float64Array(n), rt: new Float64Array(3 * m), lam: new Float64Array(n), tb: new Float64Array(3), X: new Float64Array(9 * m), G: new Float64Array(9 * Math.max(1, m - 1)), D: new Float64Array(3 * m), Gh: new Float64Array(9), Gt: new Float64Array(9), M1: new Float64Array(9), M2: new Float64Array(9), M3: new Float64Array(9) };
}
/** G = ½ (ω_w I − [ω_v]×) R(qa)ᵀ, where ω = q̄a qb is in T4 (∂Im(q̄a qb) / ∂θb; ∂ / ∂θa = −G), into o. */
function darbouxJacobian(qa, a, o, M1, M2, M3) {
    skew(T4, M1);
    for (let c = 0; c < 9; c++)
        M1[c] = -M1[c];
    M1[0] += T4[3];
    M1[4] += T4[3];
    M1[8] += T4[3];
    rotm(qa, a, M2);
    mm(M1, transpose(M2, M3), M2);
    for (let c = 0; c < 9; c++)
        o[c] = 0.5 * M2[c];
}
/** A clamp's rows: its error against its rest and its compliance into b and the band's diagonal block at block row r. */
function clampRows(cl, L, b, r, h2, G, M2, w) {
    for (let c = 0; c < 3; c++) {
        const Kc = cl.K[c], at = Kc > 0 ? 1 / (Kc * h2) : 1e30;
        b[3 * r + c] = -DC[c] - at * cl.lam[c];
        L[(3 * r + c) * (BW + 1) + BW] += at;
    }
    mmT(G, G, M2);
    addBlock(L, r, r, M2, w);
}
/**
 * One direct solve of every strand's stretch-shear and bend-twist (XPBD), with the clamps (a soldered or crimped end's
 * joint frame against its end edge), and the positions and frames it moves. Block rows, per strand: [head clamp],
 * S0, B0, S1, …, S(m−1), [tail clamp]; each couples only to those within two rows.
 *
 * Each iteration is a Newton step of the sub-step's equations, M (x − x̃) = Jᵀ λ and C + α̃ λ = 0, with the bend-twist
 * rows' share of the first one's residual kept (g in Macklin, Müller and Chentanez 2016, eq. 9, which XPBD drops):
 * R.dB is how far the bend-twist and clamp rows have turned each frame in this sub-step, and r = dB − W J_B(q)ᵀ λ_B is
 * how far that is from what their multipliers give through their Jacobians where the frames are now. Dropped, the
 * turn of the first iteration stays along the Jacobians of the predicted frames: the bending moment's turn with the
 * frame (its geometric stiffness) is explicit, unstable once λ h² W passes about 4, and a stiff loaded rod flips
 * between two shapes at every sub-step for ever (a flat flex of 18 GPa, 6.5 × 0.15 mm, in two sockets at 8 sub-steps
 * of 240 Hz). The stretch-shear rows' residual stays dropped, as in XPBD: kept, a cord on another cord did not come
 * to rest at two iterations (their contacts are outside the Newton step).
 */
function solveDirect(R, p, w, h2) {
    const W = R.scratch ??= directScratch(R), { q, wq, l0, K, lamS, lamB, held, curve, attach, dB, cn, fv } = R;
    const { L, b, rt, lam, tb, X, G, D, Gh, Gt, M1, M2, M3 } = W;
    for (let s = 0; s < R.nS; s++) {
        const n0 = R.start[s], m = R.start[s + 1] - n0 - 1;
        if (m < 1)
            continue;
        const e0 = n0 - s, k0 = n0 - 2 * s, head = R.clampHead[s] >= 0 ? attach[R.clampHead[s]] : null, tail = R.clampTail[s] >= 0 ? attach[R.clampTail[s]] : null;
        const h0 = head ? 1 : 0, T = h0 + 2 * m - 1, nb = T + (tail ? 1 : 0), N = 3 * nb;
        L.fill(0, 0, N * (BW + 1));
        const wp = i => (held[i] ? 0 : w[i]), eh = R.edgeHeld, wr = e => (eh && eh[e] ? 0 : wq[e]);
        // A node held on a body along n (contactInSolve) weighs w (I − n nᵀ): the solve does not move it along n.
        const onBody = i => (held[i] || !w[i] ? false : cn[3 * i] !== 0 || cn[3 * i + 1] !== 0 || cn[3 * i + 2] !== 0);
        const nnT = i => { const o = 3 * i; for (let a = 0; a < 3; a++) for (let c = 0; c < 3; c++) NN[3 * a + c] = cn[o + a] * cn[o + c]; return NN; };
        // Per edge: d3, [d3]×, the stretch-shear's error and compliance.
        for (let j = 0; j < m; j++) {
            const e = e0 + j, i0 = 3 * (n0 + j), i1 = i0 + 3, l = l0[e];
            director(q, 4 * e, 2, D3);
            D[3 * j] = D3[0];
            D[3 * j + 1] = D3[1];
            D[3 * j + 2] = D3[2];
            skew(D3, M1);
            X.set(M1, 9 * j);
            const dx = p[i1] - p[i0], dy = p[i1 + 1] - p[i0 + 1], dz = p[i1 + 2] - p[i0 + 2], eps = Math.hypot(dx, dy, dz) / l - 1;
            const ks = Math.abs(eps) > 1e-9 ? tensionAt(curve, eps) / eps : curve.k0, at = ks > 0 ? 1 / (ks * l * h2) : 1e30;
            const br = h0 + 2 * j, r = 3 * br, wa = wp(n0 + j), wb = wp(n0 + j + 1), wt = wr(e);
            if (eh && eh[e]) {
                // A held edge carries no constraint of its own: its rows are the identity, its multipliers do not move.
                for (let c = 0; c < 3; c++) {
                    b[r + c] = 0;
                    L[(r + c) * (BW + 1) + BW] += 1;
                }
                continue;
            }
            b[r] = -(dx / l - D3[0]) - at * lamS[3 * e];
            b[r + 1] = -(dy / l - D3[1]) - at * lamS[3 * e + 1];
            b[r + 2] = -(dz / l - D3[2]) - at * lamS[3 * e + 2];
            // A(S, S) = (wa + wb) / l² I + wt [d3]× [d3]×ᵀ + α̃ I.
            mmT(M1, M1, M2);
            addBlock(L, br, br, M2, wt);
            for (let c = 0; c < 3; c++)
                L[(r + c) * (BW + 1) + BW] += (wa + wb) / (l * l) + at;
            if (onBody(n0 + j))
                addBlock(L, br, br, nnT(n0 + j), -wa / (l * l));
            if (onBody(n0 + j + 1))
                addBlock(L, br, br, nnT(n0 + j + 1), -wb / (l * l));
            if (j > 0) {
                // A(S_j, S_{j−1}) through their shared node: −W / (l_{j−1} l_j).
                const cc = -wa / (l0[e - 1] * l);
                for (let c = 0; c < 3; c++)
                    L[(r + c) * (BW + 1) + (r - 6 + c - (r + c) + BW)] += cc;
                if (onBody(n0 + j))
                    addBlock(L, br, br - 2, nnT(n0 + j), -cc);
            }
        }
        // Per pair: the bend-twist's error, its compliance and G (∂Ω / ∂θ1; ∂Ω / ∂θ0 = −G).
        for (let j = 0; j + 1 < m; j++) {
            const e = e0 + j, kk = k0 + j, br = h0 + 2 * j + 1, r = 3 * br;
            darbouxError(R, kk, DC);
            darbouxJacobian(q, 4 * e, M3, M1, M2, G.subarray(9 * j, 9 * j + 9));
            const Gj = G.subarray(9 * j, 9 * j + 9);
            Gj.set(M3);
            const w0 = wr(e), w1 = wr(e + 1);
            for (let c = 0; c < 3; c++) {
                const Kc = K[3 * kk + c], at = Kc > 0 ? 1 / (Kc * h2) : 1e30;
                b[r + c] = -DC[c] - at * lamB[3 * kk + c];
                L[(r + c) * (BW + 1) + BW] += at;
            }
            // A(B, B) = (w0 + w1) G Gᵀ; A(B_j, S_j) = −G w0 [d3_j]×ᵀ; A(S_{j+1}, B_j) = [d3_{j+1}]× w1 Gᵀ;
            // A(B_j, B_{j−1}) = −G_j w0 G_{j−1}ᵀ (through edge j).
            mmT(Gj, Gj, M2);
            addBlock(L, br, br, M2, w0 + w1);
            mmT(Gj, X.subarray(9 * j, 9 * j + 9), M2);
            addBlock(L, br, br - 1, M2, -w0);
            mmT(X.subarray(9 * (j + 1), 9 * (j + 1) + 9), Gj, M2);
            addBlock(L, br + 1, br, M2, w1);
            if (j > 0) {
                mmT(Gj, G.subarray(9 * (j - 1), 9 * j), M2);
                addBlock(L, br, br - 2, M2, -w0);
            }
        }
        if (head) {
            // Ω = q̄c q0: θ0 is its second side (J = +Gh).
            darboux(head.qc, 0, q, 4 * e0, head.O0, 0, DC);
            darbouxJacobian(head.qc, 0, Gh, M1, M2, M3);
            const w0 = wr(e0);
            clampRows(head, L, b, 0, h2, Gh, M2, w0);
            mmT(X.subarray(0, 9), Gh, M2);
            addBlock(L, 1, 0, M2, w0);
            if (m > 1) {
                mmT(G.subarray(0, 9), Gh, M2);
                addBlock(L, 2, 0, M2, -w0);
            }
        }
        if (tail) {
            // Ω = q̄(m−1) qc: θ(m−1) is its first side (J = −Gt).
            const e = e0 + m - 1;
            darboux(q, 4 * e, tail.qc, 0, tail.O0, 0, DC);
            darbouxJacobian(q, 4 * e, Gt, M1, M2, M3);
            const w1 = wr(e);
            clampRows(tail, L, b, T, h2, Gt, M2, w1);
            mmT(Gt, X.subarray(9 * (m - 1), 9 * m), M2);
            addBlock(L, T, T - 1, M2, -w1);
            if (m > 1) {
                mmT(Gt, G.subarray(9 * (m - 2), 9 * (m - 1)), M2);
                addBlock(L, T, T - 2, M2, -w1);
            }
        }
        const addGt = (g, B, sg, t) => { t[0] += sg * (g[0] * B[0] + g[3] * B[1] + g[6] * B[2]); t[1] += sg * (g[1] * B[0] + g[4] * B[1] + g[7] * B[2]); t[2] += sg * (g[2] * B[0] + g[5] * B[1] + g[8] * B[2]); };
        const addG = (g, v, sg, o, k) => { o[k] += sg * (g[0] * v[0] + g[1] * v[1] + g[2] * v[2]); o[k + 1] += sg * (g[3] * v[0] + g[4] * v[1] + g[5] * v[2]); o[k + 2] += sg * (g[6] * v[0] + g[7] * v[1] + g[8] * v[2]); };
        /** W Jᵀ v at edge j's frame (v: the multipliers' layout of b), into t: the bend-twist and clamp rows' share alone with `bent`. */
        const turnOf = (j, v, t, bent) => {
            if (bent)
                t[0] = t[1] = t[2] = 0;
            else {
                const S = v.subarray(3 * (h0 + 2 * j), 3 * (h0 + 2 * j) + 3), Dx = D[3 * j], Dy = D[3 * j + 1], Dz = D[3 * j + 2];
                t[0] = S[1] * Dz - S[2] * Dy;
                t[1] = S[2] * Dx - S[0] * Dz;
                t[2] = S[0] * Dy - S[1] * Dx;
            }
            if (j + 1 < m)
                addGt(G.subarray(9 * j, 9 * j + 9), v.subarray(3 * (h0 + 2 * j + 1)), -1, t);
            if (j > 0)
                addGt(G.subarray(9 * (j - 1), 9 * j), v.subarray(3 * (h0 + 2 * j - 1)), 1, t);
            if (head && j === 0)
                addGt(Gh, v.subarray(0, 3), 1, t);
            if (tail && j === m - 1)
                addGt(Gt, v.subarray(3 * T, 3 * T + 3), -1, t);
            const wt = wr(e0 + j);
            t[0] *= wt;
            t[1] *= wt;
            t[2] *= wt;
        };
        // r = dB − W J_Bᵀ λ_B at each frame, and its share of each row's right side: b += J (0, r).
        for (let j = 0; j + 1 < m; j++)
            for (let c = 0; c < 3; c++)
                lam[3 * (h0 + 2 * j + 1) + c] = lamB[3 * (k0 + j) + c];
        for (let c = 0; c < 3; c++) {
            if (head)
                lam[c] = head.lam[c];
            if (tail)
                lam[3 * T + c] = tail.lam[c];
        }
        const t = [0, 0, 0], dv = [0, 0, 0];
        for (let j = 0; j < m; j++) {
            turnOf(j, lam, t, true);
            for (let c = 0; c < 3; c++)
                rt[3 * j + c] = dB[3 * (e0 + j) + c] - t[c];
        }
        for (let j = 0; j < m; j++) {
            const r = 3 * (h0 + 2 * j), Dx = D[3 * j], Dy = D[3 * j + 1], Dz = D[3 * j + 2], a = 3 * j;
            if (j + 1 < m) {
                // J_B r = G (r_θ(j+1) − r_θj).
                dv[0] = rt[a + 3] - rt[a];
                dv[1] = rt[a + 4] - rt[a + 1];
                dv[2] = rt[a + 5] - rt[a + 2];
                addG(G.subarray(9 * j, 9 * j + 9), dv, 1, b, r + 3);
            }
            if (eh && eh[e0 + j])
                continue;
            // J_S (0, r) = d3 × r.
            b[r] += Dy * rt[a + 2] - Dz * rt[a + 1];
            b[r + 1] += Dz * rt[a] - Dx * rt[a + 2];
            b[r + 2] += Dx * rt[a + 1] - Dy * rt[a];
        }
        if (head)
            addG(Gh, rt.subarray(0, 3), 1, b, 0);
        if (tail)
            addG(Gt, rt.subarray(3 * (m - 1), 3 * m), -1, b, 3 * T);
        bandCholesky(L, N, b);
        // Apply: positions by −Δλ_S / l and +Δλ_S(prev) / l(prev); frames by their rotation increments, less r.
        for (let j = 0; j < m; j++) {
            const e = e0 + j, l = l0[e], r = 3 * (h0 + 2 * j);
            for (let c = 0; c < 3; c++)
                lamS[3 * e + c] += b[r + c];
            const wa = wp(n0 + j), wb = wp(n0 + j + 1), i0 = 3 * (n0 + j), i1 = i0 + 3;
            const ba = onBody(n0 + j) ? cn[i0] * b[r] + cn[i0 + 1] * b[r + 1] + cn[i0 + 2] * b[r + 2] : 0;
            const bb = onBody(n0 + j + 1) ? cn[i1] * b[r] + cn[i1 + 1] * b[r + 1] + cn[i1 + 2] * b[r + 2] : 0;
            for (let c = 0; c < 3; c++) {
                p[i0 + c] -= wa * (b[r + c] - ba * cn[i0 + c]) / l;
                p[i1 + c] += wb * (b[r + c] - bb * cn[i1 + c]) / l;
            }
        }
        // Jᵀλ_S at each node: the stretch-shear rows' push on it (contactInSolve reads it along its normal).
        for (let j = 0; j <= m; j++) {
            const e = e0 + j, o = 3 * (n0 + j);
            for (let c = 0; c < 3; c++)
                fv[o + c] = (j < m ? -lamS[3 * e + c] / l0[e] : 0) + (j > 0 ? lamS[3 * (e - 1) + c] / l0[e - 1] : 0);
        }
        for (let j = 0; j + 1 < m; j++)
            for (let c = 0; c < 3; c++)
                lamB[3 * (k0 + j) + c] += b[3 * (h0 + 2 * j + 1) + c];
        if (head)
            for (let c = 0; c < 3; c++)
                head.lam[c] += b[c];
        if (tail)
            for (let c = 0; c < 3; c++)
                tail.lam[c] += b[3 * T + c];
        for (let j = 0; j < m; j++) {
            const e = e0 + j;
            if (!wr(e))
                continue;
            // δθ = wt ([d3]×ᵀ Δλ_S − G_jᵀ Δλ_Bj + G_{j−1}ᵀ Δλ_B(j−1)) and the clamps' share, less r.
            turnOf(j, b, t, false);
            turnOf(j, b, tb, true);
            for (let c = 0; c < 3; c++) {
                t[c] -= rt[3 * j + c];
                dB[3 * e + c] += tb[c] - rt[3 * j + c];
            }
            const o = 4 * e;
            qmul(t[0], t[1], t[2], 0, q[o], q[o + 1], q[o + 2], q[o + 3], T4, 0);
            for (let c = 0; c < 4; c++)
                q[o + c] += 0.5 * T4[c];
            normalize(q, o);
        }
    }
}
const transpose = (A, o) => { o[0] = A[0]; o[1] = A[3]; o[2] = A[6]; o[3] = A[1]; o[4] = A[4]; o[5] = A[7]; o[6] = A[2]; o[7] = A[5]; o[8] = A[8]; return o; };
/** After a sub-step that is `share` of the step, each hold's force on the rod (N, averaged over the step's time): the reaction to the end edge's (or, for a lead in a socket, the edge after its clamped one's) stretch-shear force on its node. */
function holdForces(set, attach, h2, share) {
    const R = set.rod;
    for (const a of attach) {
        if (a.state === 'released')
            continue;
        // A stuck lead is clamped on its first edge: the force reaches it through the edge after that one.
        const next = a.endEdge + (a.atHead ? 1 : -1), clamped = a.hold === 'insert' && a.state === 'inserted' && R.strandOf[next] === R.strandOf[a.endEdge];
        const e = clamped ? next : a.endEdge, l = R.l0[e], sg = a.atHead ? 1 : -1, f = [0, 0, 0];
        // The constraint's force on the end node is ∓λ / (l h²); the hold's on the rod is its opposite.
        for (let d = 0; d < 3; d++) {
            f[d] = sg * R.lamS[3 * e + d] / (l * h2);
            a.force[d] += f[d] * share;
        }
    }
}
/**
 * One turn's return to its yield surface: C its elastic Darboux difference (C[3] the sign of the rest it was nearer),
 * the rest O (at r) moved toward the shape, its yields (bend about d1 and d2 as an ellipse, twist) grown by hardening.
 * `half` is half the pair's length (C / half is a curvature). Returns the new yields, or null when it did not yield.
 */
function yieldTurn(C, O, r, k1, k2, kt, half, hard) {
    const sg = C[3], bx = C[0] / half, by = C[1] / half, tw = C[2] / half, ratio = Math.hypot(bx / k1, by / k2);
    let moved = false;
    if (ratio > 1) {
        // The elastic part left is C (1 + h (r − 1)) / r; the rest moves by the remainder (C is q̄0q1 − ±Ω0, so the
        // rest's vector part moves by ± that).
        const keep = (1 + hard * (ratio - 1)) / ratio, f = (1 - keep) * sg * half;
        O[r] += f * bx;
        O[r + 1] += f * by;
        k1 *= 1 + hard * (ratio - 1);
        k2 *= 1 + hard * (ratio - 1);
        moved = true;
    }
    if (Math.abs(tw) > kt) {
        const f = Math.abs(tw) - kt;
        O[r + 2] += sg * f * (1 - hard) * Math.sign(tw) * half;
        kt += hard * f;
        moved = true;
    }
    if (!moved)
        return null;
    const v2 = O[r] ** 2 + O[r + 1] ** 2 + O[r + 2] ** 2;
    O[r + 3] = Math.sign(O[r + 3] || 1) * Math.sqrt(Math.max(0, 1 - Math.min(v2, 1)));
    normalize(O, r);
    return [k1, k2, kt];
}
/**
 * Plasticity after a sub-step: each pair's elastic bend (in d1, d2) and twist, and each edge's stretch, against its
 * yield; past it the rest moves toward the shape it is in (linear hardening: the elastic part left is the yield grown by
 * h × the excess).
 */
function yieldStep(R, h2) {
    const { O0, ky1, ky2, ty, ey, hard, ell, l0, ea, q } = R;
    for (let k = 0; k < R.nP; k++) {
        darbouxError(R, k, DC);
        const Y = yieldTurn(DC, O0, 4 * k, ky1[k], ky2[k], ty[k], ell[k] / 2, hard);
        if (Y) {
            R.restVersion = (R.restVersion ?? 0) + 1;
            ky1[k] = Y[0];
            ky2[k] = Y[1];
            ty[k] = Y[2];
        }
    }
    // A soldered or crimped end yields at its joint as a pair does.
    for (const a of R.attach)
        if (a.edge !== undefined && a.state !== 'released') {
            if (a.head)
                darboux(a.qc, 0, q, 4 * a.edge, a.O0, 0, DC);
            else
                darboux(q, 4 * a.edge, a.qc, 0, a.O0, 0, DC);
            const Y = yieldTurn(DC, a.O0, 0, a.ky[0], a.ky[1], a.ty, a.half, hard);
            if (Y) {
                R.restVersion = (R.restVersion ?? 0) + 1;
                a.ky = [Y[0], Y[1]];
                a.ty = Y[2];
            }
        }
    // Stretch: by the force the edge carries (its multiplier along d3), not by its strain, which the steps do not
    // resolve (a wire's stretch is far stiffer than its steps: what strain is left is the solve's, not the load's).
    if (ey[0] !== Infinity) {
        const EA = R.curve.k0;
        for (let e = 0; e < R.nE; e++) {
            director(q, 4 * e, 2, D3);
            const N = (R.lamS[3 * e] * D3[0] + R.lamS[3 * e + 1] * D3[1] + R.lamS[3 * e + 2] * D3[2]) / (l0[e] * h2), eps = N / EA;
            if (Math.abs(eps) > ey[e]) {
                const f = Math.abs(eps) - ey[e];
                l0[e] *= 1 + Math.sign(eps) * f * (1 - hard);
                R.restVersion = (R.restVersion ?? 0) + 1;
                ey[e] += hard * f;
            }
        }
    }
}
/** Each node's s: how near its bend is to yield (its pairs' elastic curvature over the yield ellipse; 1 at yield, 0 for a rod that does not yield). */
function rodRatios(set) {
    const R = set.rod, { ratio, pe, ea, ell, ky1, ky2 } = R;
    ratio.fill(0);
    for (let k = 0; k < R.nP; k++) {
        darbouxError(R, k, DC);
        const half = ell[k] / 2, r = Math.hypot(DC[0] / half / ky1[k], DC[1] / half / ky2[k]), node = ea[pe[k]] + 1;
        ratio[node] = Math.max(ratio[node], r);
    }
    for (let i = 0; i < set.count; i++) {
        set.s[i] = ratio[i];
        set.tag[i] = R.touch[i];
    }
}
// ---- deformable contact ---------------------------------------------------------------------------------------------
/** A cloth's triangles where its particles are now, as a triangle collider (world frame): a tree over them. */
function liveTriangles(cs) {
    return triangleIndex(Float64Array.from(cs.x.subarray(0, 3 * cs.count)), cs.cloth.tris);
}
/**
 * How far a rod set's node may go in a step of dt (m): the farther of its speed's travel and the farthest it went from
 * a step's start in the last steps (a contact or a held end moves a node more than its speed says). Unknown (Infinity)
 * before its first step and under a grab.
 */
function nodeMove(s, i, dt) {
    const E = s.rod, v = s.v;
    return E.stepped && !s.grab ? Math.max(E.went[i], dt * Math.sqrt(v[3 * i] ** 2 + v[3 * i + 1] ** 2 + v[3 * i + 2] ** 2)) : Infinity;
}
/** Each segment's move (the farther of its nodes'), into o from k. */
function segmentMoves(s, dt, o, k) {
    const E = s.rod;
    for (let e = 0; e < E.nE; e++)
        o[k + e] = Math.max(nodeMove(s, E.ea[e], dt), nodeMove(s, E.ea[e] + 1, dt));
}
/**
 * Whether every node of a rod is within twice its move and half its radius of where the step started: segmentPairs
 * kept the pairs nearer than their radii, a margin of two radii and twice both moves, so no pair it left out touches
 * yet, nor after the pushes of one pass of the contacts (each less than a radius).
 * The step's start speeds are read from vPrev. `far` takes each node's farthest so far.
 */
function withinMoves(R, n, p, xs, dt, far) {
    const vs = R.vPrev, went = R.went;
    let ok = true;
    for (let i = 0; i < n; i++) {
        const m = 2 * Math.max(went[i], dt * Math.sqrt(vs[3 * i] ** 2 + vs[3 * i + 1] ** 2 + vs[3 * i + 2] ** 2)) + R.radius / 2;
        const gone = (p[3 * i] - xs[3 * i]) ** 2 + (p[3 * i + 1] - xs[3 * i + 1]) ** 2 + (p[3 * i + 2] - xs[3 * i + 2]) ** 2;
        if (gone > far[i])
            far[i] = gone;
        if (gone > m * m)
            ok = false;
    }
    return ok;
}
/**
 * The pairs of segments that may touch this step: { a (segment of this set), b (of this set, or of rods[o]), o (−1:
 * this set) } as a flat Int32Array of triples. A segment is an edge; its own strand's near neighbours (nearer at rest
 * than the contact distance) are left out. A pair is kept only when its segments, where they are at the step's start,
 * are nearer than their radii and twice what both may go in the step (segmentMoves), when `bounded`. `X0`: this
 * set's nodes at the step's start.
 */
function segmentPairs(set, rods, reach, dt, bounded, X0 = set.x) {
    const R = set.rod, r = R.radius, sets = [set, ...rods], within = set.spec.rod.strand_contact !== false;
    // Strands that do not meet each other (a head of hair's guides, each standing for many hairs) and no other rods.
    if (!within && !rods.length)
        return new Int32Array(0);
    let total = 0, lmax = 0;
    for (const s of sets) {
        total += s.rod.nE;
        for (let e = 0; e < s.rod.nE; e++)
            lmax = Math.max(lmax, s.rod.l0[e]);
    }
    // Each segment's set, edge, middle and half its length plus its radius, where the nodes are at the step's start.
    const SI = new Int32Array(total), SE = new Int32Array(total), M = new Float64Array(3 * total), H = new Float64Array(total), D = new Float64Array(total);
    let k = 0;
    sets.forEach((s, si) => {
        segmentMoves(s, dt, D, k);
        const E = s.rod, X = si === 0 ? X0 : s.x;
        for (let e = 0; e < E.nE; e++, k++) {
            const i = 3 * E.ea[e];
            SI[k] = si;
            SE[k] = e;
            M[3 * k] = (X[i] + X[i + 3]) / 2;
            M[3 * k + 1] = (X[i + 1] + X[i + 4]) / 2;
            M[3 * k + 2] = (X[i + 2] + X[i + 5]) / 2;
            H[k] = E.l0[e] / 2 + E.radius;
        }
    });
    const rmax = Math.max(r, ...rods.map(s => s.rod.radius)), cell = Math.max(lmax + 2 * rmax + reach, 1e-6), out = [];
    // A spatial hash in two typed arrays (a counting sort by bucket): a bucket two cells share only adds candidates,
    // which the distance test below drops.
    let T = 1;
    while (T < 2 * total)
        T <<= 1;
    const cellOf = v => Math.floor(v / cell), hash = (x, y, z) => (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) & (T - 1);
    const bucket = new Int32Array(total), first = new Int32Array(T + 1), order = new Int32Array(total);
    for (let j = 0; j < total; j++)
        first[(bucket[j] = hash(cellOf(M[3 * j]), cellOf(M[3 * j + 1]), cellOf(M[3 * j + 2]))) + 1]++;
    for (let b = 0; b < T; b++)
        first[b + 1] += first[b];
    const fill = first.slice(0, T);
    for (let j = 0; j < total; j++)
        order[fill[bucket[j]]++] = j;
    const seen = new Int32Array(27);
    // Neighbours along a strand nearer at rest than the contact distance do not collide.
    const skip = Math.ceil(2 * r / Math.max(set.spacing, 1e-9)) + 1;
    for (let k = 0; k < R.nE; k++) {
        // Pairs start at this set's segments (the first R.nE).
        const e = SE[k], cx = cellOf(M[3 * k]), cy = cellOf(M[3 * k + 1]), cz = cellOf(M[3 * k + 2]);
        let nb = 0;
        for (let dz = -1; dz <= 1; dz++)
            for (let dy = -1; dy <= 1; dy++)
                for (let dx = -1; dx <= 1; dx++) {
                    const b = hash(cx + dx, cy + dy, cz + dz);
                    // A bucket two neighbour cells hash to is read once.
                    let dup = false;
                    for (let u = 0; u < nb; u++)
                        if (seen[u] === b) {
                            dup = true;
                            break;
                        }
                    if (dup)
                        continue;
                    seen[nb++] = b;
                    for (let t = first[b]; t < first[b + 1]; t++) {
                        const j = order[t], sj = SI[j], f = SE[j];
                        if (sj === 0) {
                            if (!within || f <= e)
                                continue;
                            if (R.strandOf[f] === R.strandOf[e] && f - e <= skip)
                                continue;
                        }
                        // Only a pair whose segments' spheres come within reach of each other (the cells are coarse),
                        const mx = M[3 * k] - M[3 * j], my = M[3 * k + 1] - M[3 * j + 1], mz = M[3 * k + 2] - M[3 * j + 2], gap = H[k] + H[j] + reach;
                        if (mx * mx + my * my + mz * mz > gap * gap)
                            continue;
                        // and whose segments are, at the step's start, nearer than their radii and both their moves.
                        const os = sets[sj], c = 3 * os.rod.ea[f];
                        if (!bounded) {
                            out.push(e, f, sj - 1);
                            continue;
                        }
                        PT_of(X0, R.ea[e], S1);
                        PT_of(X0, R.ea[e] + 1, S2);
                        const OX = sj === 0 ? X0 : os.x;
                        S3[0] = OX[c], S3[1] = OX[c + 1], S3[2] = OX[c + 2];
                        S4[0] = OX[c + 3], S4[1] = OX[c + 4], S4[2] = OX[c + 5];
                        closestSegments(S1, S2, S3, S4, ST);
                        const ps = ST[0], pt = ST[1], ux = S1[0] + (S2[0] - S1[0]) * ps - S3[0] - (S4[0] - S3[0]) * pt, uy = S1[1] + (S2[1] - S1[1]) * ps - S3[1] - (S4[1] - S3[1]) * pt, uz = S1[2] + (S2[2] - S1[2]) * ps - S3[2] - (S4[2] - S3[2]) * pt;
                        // Twice both moves and a margin of two radii.
                        const near = 3 * r + os.rod.radius + 2 * (D[k] + D[j]);
                        if (ux * ux + uy * uy + uz * uz >= near * near)
                            continue;
                        out.push(e, f, sj - 1);
                    }
                }
    }
    return Int32Array.from(out);
}
/** The closest points of segments p1q1 and p2q2: their parameters s, t in [0, 1] (Ericson 5.1.9). */
function closestSegments(P1, Q1, P2, Q2, out) {
    const d1x = Q1[0] - P1[0], d1y = Q1[1] - P1[1], d1z = Q1[2] - P1[2], d2x = Q2[0] - P2[0], d2y = Q2[1] - P2[1], d2z = Q2[2] - P2[2];
    const rx = P1[0] - P2[0], ry = P1[1] - P2[1], rz = P1[2] - P2[2];
    const a = d1x * d1x + d1y * d1y + d1z * d1z, e = d2x * d2x + d2y * d2y + d2z * d2z, f = d2x * rx + d2y * ry + d2z * rz;
    let s, t;
    if (a <= 1e-24 && e <= 1e-24) {
        s = t = 0;
    }
    else if (a <= 1e-24) {
        s = 0;
        t = Math.min(1, Math.max(0, f / e));
    }
    else {
        const c = d1x * rx + d1y * ry + d1z * rz;
        if (e <= 1e-24) {
            t = 0;
            s = Math.min(1, Math.max(0, -c / a));
        }
        else {
            const b = d1x * d2x + d1y * d2y + d1z * d2z, den = a * e - b * b;
            s = den > 1e-30 ? Math.min(1, Math.max(0, (b * f - c * e) / den)) : 0;
            t = (b * s + f) / e;
            if (t < 0) {
                t = 0;
                s = Math.min(1, Math.max(0, -c / a));
            }
            else if (t > 1) {
                t = 1;
                s = Math.min(1, Math.max(0, (b - c) / a));
            }
        }
    }
    out[0] = s;
    out[1] = t;
}
const S1 = [0, 0, 0], S2 = [0, 0, 0], S3 = [0, 0, 0], S4 = [0, 0, 0], ST = [0, 0];
/** Every candidate pair of segments pushed apart to the sum of their radii, with Coulomb friction (μ = friction). */
function solveSegments(set, pairs, rods, mu) {
    const R = set.rod, p = set.p, x = set.x, w = set.w;
    for (let k = 0; k < pairs.length; k += 3) {
        const e = pairs[k], f = pairs[k + 1], o = pairs[k + 2], other = o < 0 ? set : rods[o];
        const a = R.ea[e], b = a + 1, c = other.rod.ea[f], d = c + 1, P2 = o < 0 ? p : other.x;
        PT_of(p, a, S1);
        PT_of(p, b, S2);
        PT_of(P2, c, S3);
        PT_of(P2, d, S4);
        closestSegments(S1, S2, S3, S4, ST);
        const s = ST[0], t = ST[1];
        const ux = S1[0] + (S2[0] - S1[0]) * s - S3[0] - (S4[0] - S3[0]) * t, uy = S1[1] + (S2[1] - S1[1]) * s - S3[1] - (S4[1] - S3[1]) * t, uz = S1[2] + (S2[2] - S1[2]) * s - S3[2] - (S4[2] - S3[2]) * t;
        const dist = Math.hypot(ux, uy, uz), rr = R.radius + other.rod.radius;
        if (dist >= rr || dist < 1e-12)
            continue;
        const nx = ux / dist, ny = uy / dist, nz = uz / dist, pen = rr - dist;
        const fixedA = R.held[a] ? 0 : w[a], fixedB = R.held[b] ? 0 : w[b];
        const wa = (1 - s) ** 2 * fixedA + s * s * fixedB;
        const wc = o < 0 ? (other.rod.held[c] ? 0 : w[c]) : 0, wd = o < 0 ? (other.rod.held[d] ? 0 : w[d]) : 0, wb = (1 - t) ** 2 * wc + t * t * wd, ws = wa + wb;
        if (!(ws > 0))
            continue;
        const dl = pen / ws;
        // The relative slip this sub-step at the contact, its part across the normal, held by friction up to μ × the push.
        const X2 = o < 0 ? x : other.x;
        const sx = ((p[3 * a] - x[3 * a]) * (1 - s) + (p[3 * b] - x[3 * b]) * s) - ((P2[3 * c] - X2[3 * c]) * (1 - t) + (P2[3 * d] - X2[3 * d]) * t);
        const sy = ((p[3 * a + 1] - x[3 * a + 1]) * (1 - s) + (p[3 * b + 1] - x[3 * b + 1]) * s) - ((P2[3 * c + 1] - X2[3 * c + 1]) * (1 - t) + (P2[3 * d + 1] - X2[3 * d + 1]) * t);
        const sz = ((p[3 * a + 2] - x[3 * a + 2]) * (1 - s) + (p[3 * b + 2] - x[3 * b + 2]) * s) - ((P2[3 * c + 2] - X2[3 * c + 2]) * (1 - t) + (P2[3 * d + 2] - X2[3 * d + 2]) * t);
        const sn = sx * nx + sy * ny + sz * nz, tx = sx - sn * nx, ty = sy - sn * ny, tz = sz - sn * nz, tl = Math.hypot(tx, ty, tz);
        const keep = tl > 1e-15 ? Math.min(1, mu * pen / tl) : 0, fx = -tx * keep / ws, fy = -ty * keep / ws, fz = -tz * keep / ws;
        const ex = nx * dl + fx, ey = ny * dl + fy, ez = nz * dl + fz;
        const ka = (1 - s) * fixedA, kb = s * fixedB;
        p[3 * a] += ka * ex; p[3 * a + 1] += ka * ey; p[3 * a + 2] += ka * ez;
        p[3 * b] += kb * ex; p[3 * b + 1] += kb * ey; p[3 * b + 2] += kb * ez;
        // Strands laid through each other are separated without speed in the set's first START_S: the sub-step's start
        // moves with the push's part along the normal, up to the overlap it began with, so they are not flung
        // (v = (p - x) / h). Only then: a contact made while the set steps takes away the speed that pressed it. A
        // resting contact begins each sub-step a round-off or a Gauss-Seidel residual (microns, in a stack of ribbons
        // crossing at one point) inside its radii; a start moved with it took away none of gravity's speed, which grew
        // g h a sub-step until the node jumped clear, and crossed ribbons over a dome buzzed at 10 to 250 mm/s for ever.
        let xl = 0;
        if (set.t < START_S) {
            const ox = ((x[3 * a] * (1 - s) + x[3 * b] * s) - (X2[3 * c] * (1 - t) + X2[3 * d] * t)), oy = ((x[3 * a + 1] * (1 - s) + x[3 * b + 1] * s) - (X2[3 * c + 1] * (1 - t) + X2[3 * d + 1] * t)), oz = ((x[3 * a + 2] * (1 - s) + x[3 * b + 2] * s) - (X2[3 * c + 2] * (1 - t) + X2[3 * d + 2] * t));
            const start = rr - Math.sqrt(ox * ox + oy * oy + oz * oz);
            if (start > 0)
                xl = Math.min(start, pen) / ws;
        }
        if (xl > 0) {
            x[3 * a] += ka * nx * xl; x[3 * a + 1] += ka * ny * xl; x[3 * a + 2] += ka * nz * xl;
            x[3 * b] += kb * nx * xl; x[3 * b + 1] += kb * ny * xl; x[3 * b + 2] += kb * nz * xl;
        }
        if (o < 0) {
            const kc = (1 - t) * wc, kd = t * wd;
            p[3 * c] -= kc * ex; p[3 * c + 1] -= kc * ey; p[3 * c + 2] -= kc * ez;
            p[3 * d] -= kd * ex; p[3 * d + 1] -= kd * ey; p[3 * d + 2] -= kd * ez;
            if (xl > 0) {
                x[3 * c] -= kc * nx * xl; x[3 * c + 1] -= kc * ny * xl; x[3 * c + 2] -= kc * nz * xl;
                x[3 * d] -= kd * nx * xl; x[3 * d + 1] -= kd * ny * xl; x[3 * d + 2] -= kd * nz * xl;
            }
        }
        if (R.touch[a] === -2)
            R.touch[a] = -4;
    }
}
// ---- reading a rod back ----------------------------------------------------------------------------------------------
/**
 * Each strand's rest shape now (metres): the shape it springs back to with nothing on it, built from its rest lengths
 * and rest turns (plasticity moves them), laid where the strand lies now (the best fit of its nodes: Kabsch). What a
 * permanent bend writes back as the rod's points.
 */
export function rodRestShape(set) {
    const R = set.rod, out = [];
    let pair = 0;
    for (let s = 0; s < R.nS; s++) {
        const a = R.start[s], b = R.start[s + 1], m = b - a, e0 = a - s;
        const pts = [[0, 0, 0]], qq = new Float64Array(4);
        qq[3] = 1;
        for (let k = 0; k + 1 < m; k++) {
            if (k > 0) {
                const r = 4 * pair++;
                qmul(qq[0], qq[1], qq[2], qq[3], R.O0[r], R.O0[r + 1], R.O0[r + 2], R.O0[r + 3], T4, 0);
                for (let c = 0; c < 4; c++)
                    qq[c] = T4[c];
                normalize(qq, 0);
            }
            director(qq, 0, 2, D3);
            const l = R.l0[e0 + k], last = pts[pts.length - 1];
            pts.push([last[0] + D3[0] * l, last[1] + D3[1] * l, last[2] + D3[2] * l]);
        }
        out.push(fitOnto(pts, set.x, a));
    }
    return out;
}
/**
 * Where the free end of the strand soldered or crimped at attachment `a` is at rest, in the frame of the body it is
 * held on (m): the strand's rest shape (its edges' rest lengths and rest turns, a bend set past yield included) from the
 * joint's rest frame, with nothing on it. Null before the joint has its frame (its first step) or for another hold.
 * `R.restVersion` counts the rest shape's changes: what is read from this is read again when it moves.
 */
export function restTipInBody(set, a) {
    const R = set.rod;
    if (a.edge === undefined || !a.qLocal)
        return null;
    const s = R.strandOf[a.edge], first = R.start[s], last = R.start[s + 1] - 1, e0 = first - s, m = last - first + 1;
    let pair = 0;
    for (let k = 0; k < s; k++)
        pair += Math.max(0, R.start[k + 1] - R.start[k] - 2);
    // The strand's rest shape in its first edge's frame: node 0 at the origin, each edge along its rest frame's d3.
    const pts = [[0, 0, 0]], qq = [0, 0, 0, 1], frames = [];
    for (let k = 0; k + 1 < m; k++) {
        if (k > 0) {
            const r = 4 * (pair + k - 1);
            qmul(qq[0], qq[1], qq[2], qq[3], R.O0[r], R.O0[r + 1], R.O0[r + 2], R.O0[r + 3], T4, 0);
            for (let c = 0; c < 4; c++)
                qq[c] = T4[c];
            normalize(qq, 0);
        }
        frames.push([...qq]);
        director(qq, 0, 2, D3);
        const l = R.l0[e0 + k], p = pts[pts.length - 1];
        pts.push([p[0] + D3[0] * l, p[1] + D3[1] * l, p[2] + D3[2] * l]);
    }
    // The joint's end edge at rest, in the body's frame: the joint's frame and its rest turn (q_edge = q_joint O0 at a
    // strand's head; q_joint = q_edge O0 at its tail).
    const L = a.qLocal, O = a.O0, head = a.node === first, edgeRest = [0, 0, 0, 1];
    if (head)
        qmul(L[0], L[1], L[2], L[3], O[0], O[1], O[2], O[3], edgeRest, 0);
    else
        qmul(L[0], L[1], L[2], L[3], -O[0], -O[1], -O[2], O[3], edgeRest, 0);
    // The turn from the shape's frame to the body's: the joint's edge (first or last) onto its rest in the body.
    const f = head ? frames[0] : frames[frames.length - 1], turn = [0, 0, 0, 1];
    qmul(edgeRest[0], edgeRest[1], edgeRest[2], edgeRest[3], -f[0], -f[1], -f[2], f[3], turn, 0);
    const from = head ? pts[0] : pts[pts.length - 1], to = head ? pts[pts.length - 1] : pts[0];
    const v = rotv(turn, [to[0] - from[0], to[1] - from[1], to[2] - from[2]], [0, 0, 0]);
    return [a.at[0] + v[0], a.at[1] + v[1], a.at[2] + v[2]];
}
/** Points moved rigidly onto the nodes from `a` of X by least squares (Kabsch, by the eigenvector of Horn's quaternion matrix). */
function fitOnto(pts, X, a) {
    const m = pts.length, cp = [0, 0, 0], cx = [0, 0, 0];
    for (let i = 0; i < m; i++)
        for (let d = 0; d < 3; d++) {
            cp[d] += pts[i][d] / m;
            cx[d] += X[3 * (a + i) + d] / m;
        }
    const S = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (let i = 0; i < m; i++)
        for (let r = 0; r < 3; r++)
            for (let c = 0; c < 3; c++)
                S[r][c] += (pts[i][r] - cp[r]) * (X[3 * (a + i) + c] - cx[c]);
    const [[xx, xy, xz], [yx, yy, yz], [zx, zy, zz]] = S;
    const N = [[xx + yy + zz, yz - zy, zx - xz, xy - yx], [yz - zy, xx - yy - zz, xy + yx, zx + xz], [zx - xz, xy + yx, -xx + yy - zz, yz + zy], [xy - yx, zx + xz, yz + zy, -xx - yy + zz]];
    // The largest eigenvector by power iteration on N + cI (shifted to be positive definite).
    const c = 3 * (Math.abs(xx) + Math.abs(yy) + Math.abs(zz) + Math.abs(xy) + Math.abs(xz) + Math.abs(yx) + Math.abs(yz) + Math.abs(zx) + Math.abs(zy)) + 1e-30;
    let v = [0.5, 0.5, 0.5, 0.5];
    for (let it = 0; it < 2000; it++) {
        const nv = [0, 0, 0, 0];
        for (let r = 0; r < 4; r++)
            for (let k = 0; k < 4; k++)
                nv[r] += (N[r][k] + (r === k ? c : 0)) * v[k];
        const l = Math.hypot(...nv) || 1;
        v = nv.map(x => x / l);
    }
    // Horn's quaternion is [w, x, y, z].
    const q = [v[1], v[2], v[3], v[0]];
    return pts.map(pt => {
        const r = rotv(q, [pt[0] - cp[0], pt[1] - cp[1], pt[2] - cp[2]], [0, 0, 0]);
        return [r[0] + cx[0], r[1] + cx[1], r[2] + cx[2]];
    });
}
/** The ends' states and forces: [{ node, hold, state ('held' | 'inserted' | 'released'), force [N]: the hold's on the rod }]. */
export function rodEnds(set) {
    return set.rod.attach.map(a => ({ node: a.node, hold: a.hold, state: a.state, force: [...a.force] }));
}
/**
 * How near a free end's tip must be to a socket's mouth to be put in it (m), across the socket's axis and along it out of
 * the mouth, and how far its end edge may point off the axis (the cosine: 45°). The page's connector states and the
 * editor's placement snap (`model/rods.ts` snapLeads) read the same rule.
 */
export const SEAT_REACH = 0.0025;
export const SEAT_COS = Math.SQRT1_2;
/** How far into its socket a seated end is pressed: this share of the socket's depth (a laid rod's end goes as far). */
export const SEAT_DEPTH = 0.8;
/**
 * Put a strand's free end into a socket while the world runs (the session's `seat` command): `port` { body?, at, axis,
 * depth, retention } in `body`'s frame (m), else the world's; `bodies` the posed bodies ([{ id, p, q }]) the mouth is
 * read on. The tip must be within SEAT_REACH of the mouth across the axis and out of it, no deeper than the socket, and
 * its end edge must point into it within SEAT_COS; else it is refused, saying by how much. A soldered, crimped or pinned
 * end, or one already in a socket, is refused. The end is held where it is along the axis, then pressed in to
 * SEAT_DEPTH of the depth at the speed a lead slips; from then on it is an `insert` like one the scene starts with.
 * Returns the attachment's index.
 */
export function seatRod(set, port, bodies = []) {
    const R = set.rod, node = port.node;
    if (!Number.isInteger(node) || node < 0 || node >= set.count)
        throw Error(`seat: the rod set has no node ${node}`);
    const end = nodeEdge(R.start, node);
    const was = R.attach.findIndex(a => a.node === node);
    if (was >= 0 && !(R.attach[was].hold === 'insert' && R.attach[was].state === 'released'))
        throw Error(`seat: node ${node} is already held (${R.attach[was].hold === 'insert' ? 'in a socket' : R.attach[was].hold})`);
    if ((R.pins ?? set.spec.rod.pins ?? []).some(p => p.node === node) || set.w[node] === 0)
        throw Error(`seat: node ${node} is pinned`);
    if (!(port.depth > 0) || !(port.retention >= 0) || !port.at?.every?.(Number.isFinite) || !port.axis?.every?.(Number.isFinite))
        throw Error('seat needs a finite at and axis, a depth above 0 and a retention of 0 or more');
    const a = { node, hold: 'insert', at: [...port.at], axis: [...port.axis], depth: port.depth, retention: port.retention, ...(port.body !== undefined ? { body: port.body } : {}), state: 'inserted', s: null, force: [0, 0, 0], ...(port.socket !== undefined ? { socket: port.socket } : {}) };
    posed(a, bodies, PT, AX);
    const o = 3 * node, i = 3 * end.inner, x = set.x;
    const rel = [x[o] - PT[0], x[o + 1] - PT[1], x[o + 2] - PT[2]], along = rel[0] * AX[0] + rel[1] * AX[1] + rel[2] * AX[2];
    const across = Math.hypot(rel[0] - along * AX[0], rel[1] - along * AX[1], rel[2] - along * AX[2]);
    const el = Math.hypot(x[o] - x[i], x[o + 1] - x[i + 1], x[o + 2] - x[i + 2]) || 1;
    const points = ((x[o] - x[i]) * AX[0] + (x[o + 1] - x[i + 1]) * AX[1] + (x[o + 2] - x[i + 2]) * AX[2]) / el;
    const mm = v => `${+(v * 1000).toFixed(2)} mm`;
    if (across > SEAT_REACH || along < -SEAT_REACH || along > port.depth)
        throw Error(`seat: node ${node}'s tip is ${mm(across)} off the socket's axis and ${mm(-along)} out of its mouth; it is put in within ${mm(SEAT_REACH)} of the mouth`);
    if (points < SEAT_COS)
        throw Error(`seat: node ${node}'s end points ${+(Math.acos(Math.max(-1, Math.min(1, points))) * 180 / Math.PI).toFixed(0)}° off the socket's axis; it goes in within 45°`);
    a.inner = end.inner;
    a.endEdge = end.e;
    a.atHead = node < end.inner;
    a.seat = SEAT_DEPTH * port.depth;
    // A grab of the end or the node above it lets go: the socket holds them now.
    if (set.grab && (set.grab.index === node || set.grab.index === end.inner))
        set.grab = null;
    // The nodes within the socket's depth of the end do not collide with the body it is in.
    if (a.body !== undefined) {
        const skip = skipBodies([a], R.start, x, set.count);
        skip.forEach((b, k) => { if (b !== null) R.skip[k] = b; });
    }
    if (was >= 0)
        R.attach[was] = a;
    else
        R.attach.push(a);
    return was >= 0 ? was : R.attach.length - 1;
}
/** What a rod's force record holds: per end, its force and whether it holds. */
export function rodForceCounts(rod) {
    return rod.forces ? { ends: (rod.attach ?? []).length } : null;
}
/**
 * The rod's force record into `out` at the layout's place (world/sim.js simLayout `rods`): per end fx fy fz held. The
 * record has the scene's own ends; an end seated while the world runs (seatRod) after them is not in it.
 */
export function writeRodForces(set, out, L) {
    let o = L.at;
    for (const a of set.rod.attach.slice(0, L.ends)) {
        out[o++] = a.force[0];
        out[o++] = a.force[1];
        out[o++] = a.force[2];
        out[o++] = a.state === 'released' ? 0 : 1;
    }
}
