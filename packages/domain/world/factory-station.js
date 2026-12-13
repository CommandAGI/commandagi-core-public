/**
 * THE FACTORY STATION AROUND A ROBOT (docs/engineering.md § factory tasks, § machines, mechanisms, movers and what a run
 * measures): a task's machines as process models, the people and vehicles that pass, its zones, and what a run
 * measures of its robots, stepped beside the one engine (Rapier) at `hz`. Pure over a view of the engine:
 *
 *   view = { t, pose(id) → { p, q, v } | null, joint(constraint) → m | rad, contacts(unit) → [{ link, other, n }],
 *            actuators(unit) → { <constraint>: { q, dq, tau } } }
 *
 * `step(view)` returns the commands the station gives this tick (each with its principal: `machine:<id>`,
 * `person:<mover>` or `vehicle:<mover>`), and keeps its records (`io`: every change of a state, a signal or an output,
 * before what it drives takes effect). What the station exposes to a robot's controller is `sensors()`: each machine's
 * state and signals, each mover's hold, each zone's time clear.
 *
 *   machines  each a process model in the operations model's states (docs/factories.md § 2): `starved` (no part in its
 *             fixture), `ready`, `active` (a cycle), `blocked` (done, its part not taken). Its inputs are read from the
 *             scene: its door's leaves' travel along their constraints, its start button's travel (a rising edge), a
 *             part in its fixture's region, a latch's angle. A start with the door open, the latch open or no part is
 *             refused and recorded, and changes no state. A cycle locks the door (each leaf's constraint motor held
 *             where it is) and closes the clamp (its constraint motor's target), lasts the program's own time
 *             (`cycle_s`: factory-tasks.js cycleOf), then opens the clamp, unlocks, and records the part processed. A
 *             gauge measures the part's size along its own axis and says `pass`, which stands until its next cycle starts. An automatic door (`door.drive`)
 *             is driven by the machine: a press of its button (`door.button`, a rising edge) opens it or shuts it, its
 *             leaf's target moving at the drive's speed with a soft servo; a shutting leaf held back past `stall_m`
 *             (a hand in the window) opens again, as a door's safety edge does. A press while a cycle runs is refused.
 *             A spindle head (`head`) comes down its slide for the cycle and goes back up after it.
 *   movers    people and vehicles on their paths ([t, x, y, yaw] points, the WORLD's axes), each a kinematic body that
 *             glides along it and a deck where a part rides; a hold stops the path until a part is loaded or unloaded.
 *   meter     each robot's energy (|τ q̇| over time), its root's path and each hand's, collisions (a link pressing a fixed
 *             body, the floor or a mover past 20 N, a hand's link past 80 N; once per contact), safety violations (a
 *             keep-out zone entered, a slow zone crossed too fast, a person nearer than the task's distance while
 *             either moves, a mover touched), and each program step's start.
 *
 * Pure: no DOM, no network, no engine.
 */
const round = (v, k = 1000) => Math.round(v * k) / k;
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const rotv = ([x, y, z, w], [vx, vy, vz]) => { const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx); return [vx + w * tx + y * tz - z * ty, vy + w * ty + z * tx - x * tz, vz + w * tz + x * ty - y * tx]; };
const qinv = q => [-q[0], -q[1], -q[2], q[3]];
const inside = (p, z) => z.centre_m.every((c, i) => i >= z.half_m.length || Math.abs(p[i] - c) <= z.half_m[i] + 1e-9);
/** How near its deck's top a part's lowest point is when the part rests on the deck (m). */
export const DECK_REST_M = 0.01;
export const MOVER_PREFIX = 'mover-';
export const moverBody = id => `${MOVER_PREFIX}${id}`;
export const deckBody = id => `${MOVER_PREFIX}${id}-deck`;

/** Where a mover is at its path's time: its [t, x, y, yaw] points, linear between them, held at the ends. → { at: [x, y, yaw], v: [vx, vy] }. */
export function moverAt(mv, t) {
    const pts = mv.path, T = pts.at(-1)[0];
    if (mv.loop && T > 0)
        t %= T;
    if (t <= pts[0][0])
        return { at: pts[0].slice(1, 4), v: [0, 0] };
    for (let i = 0; i + 1 < pts.length; i++) {
        const a = pts[i], b = pts[i + 1];
        if (t <= b[0]) {
            const dt = Math.max(b[0] - a[0], 1e-9), u = (t - a[0]) / dt, dyaw = Math.atan2(Math.sin(b[3] - a[3]), Math.cos(b[3] - a[3]));
            return { at: [a[1] + u * (b[1] - a[1]), a[2] + u * (b[2] - a[2]), a[3] + u * dyaw], v: [(b[1] - a[1]) / dt, (b[2] - a[2]) / dt] };
        }
    }
    return { at: pts.at(-1).slice(1, 4), v: [0, 0] };
}

/**
 * A mover's bodies for the scene: its box (a person's or a vehicle's size) and its deck, both kinematic, where its path
 * starts. A box is a collider here: the person or the vehicle is drawn by its own model over it.
 */
export function moverBodies(mv) {
    const { at: [x, y, yaw] } = moverAt(mv, 0), h = mv.size_m.map(v => v / 2), q = [0, 0, Math.sin(yaw / 2), Math.cos(yaw / 2)];
    const out = [{ id: moverBody(mv.id), type: 'kinematic', shape: { type: 'box', hx: h[0], hy: h[1], hz: h[2] }, at: [x, y, h[2] + 0.002], rot: q, friction: 0.05, color: mv.kind === 'vehicle' ? [0.9, 0.55, 0.2] : [0.3, 0.45, 0.8] }];
    if (mv.deck) {
        const d = mv.deck, off = rotv(q, d.at_m);
        out.push({ id: deckBody(mv.id), type: 'kinematic', shape: { type: 'box', hx: d.half_m[0], hy: d.half_m[1], hz: d.half_m[2] }, at: [x + off[0], y + off[1], off[2]], rot: q, friction: d.friction ?? 0.9, color: [0.2, 0.2, 0.22] });
    }
    return out;
}

/** The station of a trial: `task` (one trial's), `scene` (its constraints), `robots`: [unit], the robots' hand bodies. */
export function createStation({ task, scene, robots = [], hz = 100, collisionN = 20, handN = 80 }) {
    const records = [];
    let seq = 0;
    const record = (t, by, what) => records.push({ kind: 'io', seq: ++seq, t: round(t, 10000), by, ...what });
    const cons = new Map((scene.constraints ?? []).map(c => [c.b, c]));
    const motorOf = body => cons.get(body);
    const zones = new Map((task.zones ?? []).map(z => [z.id, z]));
    const movers = (task.movers ?? []).map(mv => ({ mv, lag: 0, since: null, done: new Set(), held: false, at: moverAt(mv, 0).at }));
    const machines = (task.machines ?? []).map(spec => ({
        spec, id: spec.id, state: 'starved', signals: {}, pressed: false, cycles: 0, processed: [], refusals: [], part: null, tEnd: null,
        leaves: spec.door ? (spec.door.bodies ?? [spec.door.body]) : [],
        door: spec.door?.drive ? { goal: 'closed', target: 0, pressed: false, out_since: -Infinity, sent: null } : null,
    }));
    const meter = Object.fromEntries(robots.map(u => [u, { energy_j: 0, root_path_m: 0, hand_path_m: { right: 0, left: 0 }, collisions: [], violations: [], peak_collision_n: 0, last_root: null, root_start: null, last_hand: {}, touching: {}, near: {}, zone_in: {}, steps: [], last_t: null }]));
    let next = 0;

    const jointOf = (view, body) => view.joint(motorOf(body)?.id);
    const partIn = (view, m) => {
        for (const p of m.spec.fixture.parts ?? task.parts ?? [])
            if (inside(view.pose(p)?.p ?? [Infinity, Infinity, Infinity], m.spec.fixture.region))
                return p;
        return null;
    };
    const extent = (view, part, axis) => {
        const b = (scene.bodies ?? []).find(x => x.id === part), sh = b?.shape;
        if (sh?.type === 'box')
            return 2 * [sh.hx, sh.hy, sh.hz][axis];
        const pts = sh?.type === 'hulls' ? sh.pieces.flat() : sh?.points ?? [];
        return pts.length ? Math.max(...pts.map(p => p[axis])) - Math.min(...pts.map(p => p[axis])) : 0;
    };
    /** A part's lowest point now (m): its shape's corners where its pose puts them. */
    const lowestOf = (view, part) => {
        const b = (scene.bodies ?? []).find(x => x.id === part), sh = b?.shape, P = view.pose(part);
        const pts = sh?.type === 'box' ? [-1, 1].flatMap(i => [-1, 1].flatMap(j => [-1, 1].map(k => [i * sh.hx, j * sh.hy, k * sh.hz]))) : sh?.type === 'hulls' ? sh.pieces.flat() : sh?.points ?? [[0, 0, 0]];
        return Math.min(...pts.map(c => P.p[2] + rotv(P.q, c)[2]));
    };
    const go = (t, m, state, why = {}) => {
        record(t, `machine:${m.id}`, { machine: m.id, state, was: m.state, ...why });
        m.state = state;
        m.signals.state = state;
    };
    const lockCmds = (t, view, m, on) => {
        // an automatic door is held shut by its own drive, which a cycle keeps from opening
        if (!m.spec.door?.lock || m.door)
            return [];
        record(t, `machine:${m.id}`, { machine: m.id, output: 'door_lock', value: on });
        return m.leaves.map(b => {
            const c = motorOf(b);
            return on ? { verb: 'motor', constraint: c.id, target: Math.min(c.limits?.[1] ?? Infinity, Math.max(c.limits?.[0] ?? -Infinity, jointOf(view, b))), stiffness: 20000, damping: 400 }
                : { verb: 'motor', constraint: c.id, target: c.motor?.target ?? 0, stiffness: c.motor?.stiffness ?? 0, damping: c.motor?.damping ?? 0 };
        });
    };
    const clampCmd = (m, closed) => {
        const c = motorOf(m.spec.clamp.body);
        return { verb: 'motor', constraint: c.id, target: closed ? m.spec.clamp.closed_m : m.spec.clamp.open_m, stiffness: m.spec.clamp.stiffness ?? c.motor?.stiffness ?? 3000, damping: m.spec.clamp.damping ?? c.motor?.damping ?? 60 };
    };
    /** A head's slide toward `down_m` while a cycle runs, else home, at its speed: the motor's target this tick, if it moved. */
    const driveHead = (m, dt) => {
        const H = m.spec.head, c = motorOf(H.body), goal = m.state === 'active' ? H.down_m : 0, step = (H.speed_mps ?? 0.2) * dt;
        const was = m.headAt ?? 0;
        m.headAt = goal > was ? Math.min(goal, was + step) : Math.max(goal, was - step);
        return m.headAt === was ? [] : [{ verb: 'motor', constraint: c.id, target: round(m.headAt, 1e5), stiffness: c.motor?.stiffness ?? 0, damping: c.motor?.damping ?? 0 }];
    };
    /**
     * An automatic door's drive this tick: a press of its button turns its goal (open, closed), refused while a cycle
     * runs; its leaf's target moves toward the goal at the drive's speed; a shutting leaf held back opens again.
     */
    const driveDoor = (t, view, m, dt) => {
        const D = m.spec.door.drive, d = m.door, out = [], leaf = m.leaves[0], c = motorOf(leaf), q = jointOf(view, leaf);
        // a press counts once its button has been out for 0.3 s (a fingertip that bounced on the cap pressed it twice
        // in 0.5 s, and the door shut and opened again)
        const pressed = jointOf(view, m.spec.door.button.body) >= m.spec.door.button.pressed_m, edge = pressed && !d.pressed && view.t - d.out_since >= 0.3;
        if (!pressed && d.pressed)
            d.out_since = view.t;
        d.pressed = pressed;
        if (edge) {
            if (m.state === 'active') {
                m.refusals.push({ t: round(t), refused: 'door: a cycle runs' });
                record(t, `machine:${m.id}`, { machine: m.id, refused: 'door', why: 'a cycle runs: the door stays shut until it ends' });
            }
            else {
                d.goal = d.goal === 'open' ? 'closed' : 'open';
                record(t, `machine:${m.id}`, { machine: m.id, output: 'door', value: d.goal });
            }
        }
        if (d.goal === 'closed' && q - d.target > D.stall_m) {
            d.goal = 'open';
            record(t, `machine:${m.id}`, { machine: m.id, output: 'door', value: 'open', why: 'the shutting leaf met something: it opens again' });
        }
        const goal = d.goal === 'open' ? D.open_m : 0, step = D.speed_mps * dt;
        d.target = d.goal === 'open' ? Math.min(goal, d.target + step) : Math.max(goal, d.target - step);
        if (d.sent !== d.target) {
            d.sent = d.target;
            out.push({ verb: 'motor', constraint: c.id, target: round(d.target, 1e5), stiffness: D.stiffness, damping: D.damping });
        }
        return out;
    };
    const read = (t, view, m) => {
        const sig = {}, S = m.spec;
        if (S.door)
            sig.door_closed = m.leaves.every(b => { const q = jointOf(view, b); return S.door.closed_m !== undefined ? q <= S.door.closed_m : Math.abs(q) <= S.door.closed_rad; });
        if (S.door?.drive)
            sig.door_open = jointOf(view, m.leaves[0]) >= S.door.drive.open_m - 0.01;
        if (S.start)
            sig.start = jointOf(view, S.start.body) >= S.start.pressed_m;
        if (S.latch)
            sig.latched = Math.abs(jointOf(view, S.latch.body)) <= S.latch.latched_rad;
        if (S.fixture)
            sig.part_present = partIn(view, m) !== null;
        sig.state = m.state;
        sig.running = m.state === 'active';
        sig.cycles = m.cycles;
        for (const [k, v] of Object.entries(sig))
            if (m.signals[k] !== v) {
                m.signals[k] = v;
                record(t, `machine:${m.id}`, { machine: m.id, signal: k, value: v });
            }
        return sig;
    };
    const stepMachine = (t, view, m, dt) => {
        const out = [], sig = read(t, view, m), S = m.spec;
        if (m.door)
            out.push(...driveDoor(t, view, m, dt));
        const edge = sig.start && !m.pressed;
        m.pressed = !!sig.start;
        const part = S.fixture ? partIn(view, m) : null;
        if ((m.state === 'starved' || m.state === 'ready') && S.fixture) {
            const want = part !== null ? 'ready' : 'starved';
            if (want !== m.state)
                go(t, m, want, { part });
        }
        if ((m.state === 'starved' || m.state === 'ready') && edge) {
            const refuse = S.door && !sig.door_closed ? 'the door is open: its interlock refuses a start'
                : S.latch && !sig.latched ? 'the latch is open: its interlock refuses a start'
                    : S.fixture && part === null ? 'no part is in the fixture' : null;
            if (refuse) {
                m.refusals.push({ t: round(t), refused: refuse });
                record(t, `machine:${m.id}`, { machine: m.id, refused: 'start', why: refuse });
                return out;
            }
            m.part = part;
            out.push(...lockCmds(t, view, m, true));
            if (S.clamp) {
                record(t, `machine:${m.id}`, { machine: m.id, output: 'clamp', value: true });
                out.push(clampCmd(m, true));
            }
            m.tEnd = t + S.cycle_s;
            // a gauge's verdict stands until its next cycle starts: the robot reads it after it takes the part out
            // (cleared at the unload, every part went to the pass nest: inspection, every seed of 1 to 12)
            if ('pass' in m.signals)
                m.signals.pass = null;
            go(t, m, 'active', { part, program: S.program ?? null, cycle_s: S.cycle_s });
        }
        else if (m.state === 'active' && t >= m.tEnd - 1e-9) {
            if (S.clamp) {
                record(t, `machine:${m.id}`, { machine: m.id, output: 'clamp', value: false });
                out.push(clampCmd(m, false));
            }
            out.push(...lockCmds(t, view, m, false));
            m.cycles++;
            if (m.part !== null && part === m.part) {
                m.processed.push({ part: m.part, t: round(t), program: S.program ?? null });
                if (S.measure) {
                    const size = extent(view, m.part, S.measure.axis ?? 0) * 1000, ok = Math.abs(size - S.measure.nominal_mm) <= S.measure.tol_mm;
                    m.signals.pass = ok;
                    record(t, `machine:${m.id}`, { machine: m.id, signal: 'pass', value: ok, measured_mm: round(size, 100), nominal_mm: S.measure.nominal_mm, tol_mm: S.measure.tol_mm });
                    Object.assign(m.processed.at(-1), { measured_mm: round(size, 100), pass: ok });
                }
            }
            go(t, m, part !== null ? 'blocked' : 'starved', { part: m.part, processed: part === m.part });
        }
        else if (m.state === 'blocked' && part === null) {
            go(t, m, 'starved', { unloaded: m.part });
        }
        if (S.head)
            out.push(...driveHead(m, dt));
        return out;
    };
    const onDeck = (view, mv, part) => {
        if (!mv.deck)
            return false;
        const b = view.pose(deckBody(mv.id)), p = view.pose(part)?.p;
        if (!b || !p)
            return false;
        // on it: over its top, and resting there (its lowest point at the deck's top; a part held 0.1 m over the deck
        // counted as loaded, and the AMR left as the hand let go of it and threw it off)
        const rel = rotv(qinv(b.q), sub(p, b.p)), h = mv.deck.half_m;
        return Math.abs(rel[0]) <= h[0] && Math.abs(rel[1]) <= h[1] && rel[2] >= h[2] && lowestOf(view, part) - (b.p[2] + h[2]) <= DECK_REST_M;
    };
    const moverClock = (t, view, st, dt) => {
        st.held = false;
        const tau = t - st.lag;
        for (const [i, hd] of (st.mv.holds ?? []).entries()) {
            if (st.done.has(i) || tau < hd.at_s - 1e-9)
                continue;
            const on = hd.parts.some(p => onDeck(view, st.mv, p)), met = hd.until === 'loaded' ? on : !on;
            if (met) {
                st.since ??= t;
                if (t - st.since >= (hd.dwell_s ?? 0.5)) {
                    st.done.add(i);
                    st.since = null;
                    record(t, `${st.mv.kind === 'person' ? 'person' : 'vehicle'}:${st.mv.id}`, { mover: st.mv.id, hold: hd.until, met: true });
                    continue;
                }
            }
            else
                st.since = null;
            st.lag += dt;
            st.held = true;
            return hd.at_s;
        }
        return tau;
    };
    /** How long a zone stays clear of every mover from now (s, up to 30): none in it now, and none on its route within that. */
    const clearFor = (t, view, z) => {
        let s = 30;
        for (const st of movers) {
            const h = st.mv.size_m.map(v => v / 2), grown = { centre_m: z.centre_m, half_m: [z.half_m[0] + h[0], z.half_m[1] + h[1]] };
            const p = view.pose(moverBody(st.mv.id))?.p;
            if (p && inside(p, grown))
                return 0;
            const tau = t - st.lag;
            for (let k = 1; k * 0.25 <= s; k++)
                if (inside(moverAt(st.mv, tau + 0.25 * k).at, grown)) {
                    s = Math.min(s, 0.25 * (k - 1));
                    break;
                }
        }
        return s;
    };
    const measure = (t, view, unit, dt) => {
        const st = meter[unit], root = view.pose(`${unit}-pelvis`);
        if (!root)
            return;
        const act = view.actuators(unit);
        for (const a of Object.values(act))
            st.energy_j += Math.abs(a.tau * a.dq) * dt;
        st.root_start ??= root.p;
        if (st.last_root)
            st.root_path_m += Math.hypot(root.p[0] - st.last_root[0], root.p[1] - st.last_root[1]);
        st.last_root = root.p;
        for (const side of ['right', 'left']) {
            const h = view.pose(`${unit}-${side}-wrist-yaw-link`)?.p;
            if (h && st.last_hand[side])
                st.hand_path_m[side] += Math.hypot(...sub(h, st.last_hand[side]));
            if (h)
                st.last_hand[side] = h;
        }
        for (const c of view.contacts(unit)) {
            const hand = /-hand-|wrist-yaw-link$/.test(c.link), limit = hand ? handN : collisionN, key = `${c.link}|${c.other}`;
            if (!hand || c.n > handN)
                st.peak_collision_n = Math.max(st.peak_collision_n, c.n);
            if (c.n > limit) {
                const was = st.touching[key];
                if (was === undefined || t - was > 0.2) {
                    st.collisions.push({ t: round(t), link: c.link.slice(unit.length + 1), with: c.other, n: round(c.n, 10) });
                    if (c.other.startsWith(MOVER_PREFIX))
                        st.violations.push({ t: round(t), rule: 'touched a mover', with: c.other, n: round(c.n, 10) });
                }
                st.touching[key] = t;
            }
        }
        const speed = Math.hypot(root.v[0], root.v[1]);
        for (const z of zones.values()) {
            if (z.kind !== 'keep_out' && z.kind !== 'slow')
                continue;
            const bad = inside(root.p, z) && (z.kind === 'keep_out' || speed > (z.speed_mps ?? 0.3));
            if (bad && !st.zone_in[z.id])
                st.violations.push({ t: round(t), rule: z.kind === 'keep_out' ? `entered keep-out zone ${z.id}` : `crossed slow zone ${z.id} at ${speed.toFixed(2)} m/s`, zone: z.id });
            st.zone_in[z.id] = bad;
        }
        const near = task.safety?.person_m ?? 0.5;
        for (const m of movers) {
            if (m.mv.kind !== 'person')
                continue;
            const p = view.pose(moverBody(m.mv.id))?.p;
            if (!p)
                continue;
            const gap = Math.hypot(p[0] - root.p[0], p[1] - root.p[1]) - Math.max(m.mv.size_m[0], m.mv.size_m[1]) / 2 - 0.15;
            const v = m.held ? [0, 0] : moverAt(m.mv, t - m.lag).v, moving = speed > 0.1 || Math.hypot(v[0], v[1]) > 0.1;
            const bad = gap < near && moving;
            if (bad && !st.near[m.mv.id])
                st.violations.push({ t: round(t), rule: `within ${near} m of person ${m.mv.id} while moving`, gap_m: round(gap) });
            st.near[m.mv.id] = bad;
        }
    };

    return {
        records,
        machines,
        /** The commands of this tick: movers every engine step (they glide), machines and the meter at `hz`. */
        step(view, dt) {
            const t = view.t, out = [];
            for (const st of movers) {
                const { at: [x, y, yaw] } = moverAt(st.mv, moverClock(t, view, st, dt)), q = [0, 0, Math.sin(yaw / 2), Math.cos(yaw / 2)];
                st.at = [x, y, yaw];
                const by = `${st.mv.kind === 'person' ? 'person' : 'vehicle'}:${st.mv.id}`;
                out.push({ by, cmd: { verb: 'move', body: moverBody(st.mv.id), to: [x, y, st.mv.size_m[2] / 2 + 0.002], q, glide: true } });
                if (st.mv.deck) {
                    const off = rotv(q, st.mv.deck.at_m);
                    out.push({ by, cmd: { verb: 'move', body: deckBody(st.mv.id), to: [x + off[0], y + off[1], off[2]], q, glide: true } });
                }
            }
            if (t >= next - 1e-9) {
                next += 1 / hz;
                for (const m of machines)
                    out.push(...stepMachine(t, view, m, 1 / hz).map(cmd => ({ by: `machine:${m.id}`, cmd })));
                for (const u of robots)
                    measure(t, view, u, 1 / hz);
            }
            return out;
        },
        /** What a controller reads of the station: each machine's state and signals, each mover's hold, each zone's time clear. */
        sensors(view) {
            return [
                ...machines.map(m => ({ robot: m.id, channel: 'machine', values: { state: m.state, signals: { ...m.signals } } })),
                ...movers.map(st => ({ robot: st.mv.id, channel: 'mover', values: { held: st.held } })),
                ...[...zones.values()].map(z => ({ robot: z.id, channel: 'zone', values: { clear_s: clearFor(view.t, view, z) } })),
            ];
        },
        /** A program step a robot began (the meter's `steps`). */
        stepMark(unit, t, step) {
            meter[unit]?.steps.push({ t: round(t), step });
        },
        /** Whether every mover not held has gone its way (a run lasts until they have). */
        moversDone(t) {
            return movers.every(st => st.held || t - st.lag >= st.mv.path.at(-1)[0]);
        },
        machinesSummary() {
            return Object.fromEntries(machines.map(m => [m.id, { state: m.state, cycles: m.cycles, processed: m.processed, refusals: m.refusals, signals: { ...m.signals } }]));
        },
        measures() {
            return Object.fromEntries(Object.entries(meter).map(([u, st]) => [u, {
                energy_j: round(st.energy_j, 10), root_path_m: round(st.root_path_m), root_travel_m: st.root_start ? round(Math.hypot(st.last_root[0] - st.root_start[0], st.last_root[1] - st.root_start[1])) : 0,
                root_end_m: st.last_root ? [round(st.last_root[0]), round(st.last_root[1])] : null, hand_path_m: { right: round(st.hand_path_m.right), left: round(st.hand_path_m.left) },
                collisions: st.collisions, peak_collision_n: round(st.peak_collision_n, 10), violations: st.violations, steps: st.steps,
            }]));
        },
    };
}
void dot;
