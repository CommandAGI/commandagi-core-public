/**
 * THE HOST OF A SIMULATION SESSION (docs/formats.md § the simulation session): what runs where the engine is. It knows no
 * page: it takes messages (`receive`) and gives messages (`post`), so sim-worker.js is a few lines over it and another
 * place that runs a session implements these same messages.
 *
 * In:  open { rapierUrl, moduleUrl?, rest?, layout? } | load { epoch, compiled | source, settle?, values?, devices?, files? } |
 *      unload { forget? } | run | pause | step { n } | reset | speed { x } | record { on, first? } | devices { devices } |
 *      command { id, epoch, cmd, read? } | command { id, epoch, cmds } (a batch: one decision's commands, applied at one step) |
 *      inspect { id, epoch, cmd } | took { buffer? } | save { id } | restore { id, state } |
 *      bench { steps } | close | forecast { id, ask } (needs no open: a host started for one forecast, sim-forecast.js) |
 *      cell { id, ask: { scene, cell, of, rapierUrl?, devices?, overrides? } } (needs no open: one cell measured, sim-cell.js)
 * Out: compiled { epoch, compiled } | loaded { epoch, layout, hz, values, tactile, info, settling, capabilities } (again, the
 *      same epoch and the `scene` with its robots now, after a robot joined or left: another frame layout) |
 *      kept { epoch, kept } | settling { epoch, taken, t } |
 *      frame { epoch, t, step, taken, asleep, sps, policies?, ghosts?, frame, extras, particles, optics, grab, taxels, sensors, trail, connectors } or, with a
 *      scene module, frame { epoch, t, step, taken, asleep, sps, policies?, ghosts?, view, frame? } (`ghosts`: in a scene with
 *      people, the units hidden now) | records { epoch, n, frames, taxels } |
 *      acted { epoch, decisions: [{ policy, by, step, t, commands: [{ cmd, error? }] }] } (what the scene's policies did) |
 *      applied { id, step, t, effective?, state?, read?, results? } | rejected { id, error } | saved { id, state } | restored { id, ok, reason? } (sim-save.js) |
 *      benched { steps, ms } | forecasted { id, result } | measured { id, result } | error { epoch?, message, fatal? }
 *
 * A COMMAND is the engine's verb, or one of the clock's (CLOCK_VERBS: run, pause, step { n }, speed { x }, reset), which a
 * session gives as a command so that it is recorded with its principal; its answer is the step it took effect at (a step's
 * first). `add_robot` and `remove_robot` change the frame layout: a host opened with `layout` takes them (a robot given
 * while the world runs, its definition first in `devices`), stops recording, and says `loaded` again; else they are
 * refused, and a robot joins in the scene's file. `inspect { cmd: { verb: 'describe' } }` reads the world for whoever
 * grades it: every body's position and every robot's tool point, joints and what it holds, in millimetres, and the frame.
 *
 * The clock: steps follow wall time times the speed at the scene's fixed rate. Behind real time the debt is dropped, so
 * the run goes slower than real time and says so (`sps`); one turn steps at most TURN_MS of wall time, so a message is
 * never kept waiting long. One frame is in flight at a time: the next waits for `took`.
 *
 * With `rest`, a world SLEEPS when settled: once its parts' speed (sim-rest.js `motion`) has stayed under STILL for
 * SETTLED_S of scene time it stops stepping and posts nothing. A command, a new world or a restore wakes it. A world that
 * cannot rest on its own, or one being recorded, does not sleep. A world asleep is kept in the scene module's store under
 * `restKey`; a world built with a kept key starts there, asleep, without a step. `settle` steps a world that starts anew
 * out of sight, as fast as this thread goes, and shows it first at rest.
 *
 * THE SCENE'S POLICIES run here, beside the engine (sim-policy-step.js): before each step whose time has come for one, it
 * decides on the world as it is and its commands take effect at that step, whatever the page is doing. What they did is
 * posted as `acted` once a turn, each decision's commands together, and the session records each command with its policy
 * as principal; each frame says each policy's phase and its ghost (`policies { phases, predict, stopped, on }`). A world
 * with policies running does not sleep. `policies { on }` (a command, recorded with who gave it) turns them off and on. A
 * save carries their state, so a restore (here or at another place) goes on with them where they were.
 *
 * A SCENE MODULE (`moduleUrl`, what a surface brings) exports `attach(engine, compiled)` → { view() → { view, transfer },
 * carry?(), resume?(carried) → boolean, info?(), read?(query) }, and optionally `compile(source)` → compiled (run here,
 * off the page's thread; a newer load replaces one not yet compiled), `keptStore()` → { get, put }, and `build` (a stamp:
 * state kept by one build is not started by another).
 */
import { SimEngine, ROBOT_VERBS } from './sim-engine.js';
import { layoutBodies, placeOf } from '../../domain/world/sim.js';
import { packCompiled, packScene, unpackCompiled } from '../../domain/world/sim-packed.js';
import { forecastOps } from './sim-forecast.js';
import { measureCell } from './sim-cell.js';
import { clothSpeed, motion, restState, startAtRest } from './sim-rest.js';
import { restoreSim, saveSim } from './sim-save.js';
import { policySteps } from './sim-policy-step.js';
/** Under this speed (m/s) a world is still: 2 mm/s, a drape at rest on what holds it. */
export const STILL = 0.002;
/** How long (s of scene time) a world stays still before it sleeps. */
export const SETTLED_S = 0.5;
/** A settle ends when no cloth particle moves faster than this (m/s), or after SETTLE_MAX_S of scene time. */
const SETTLE_SPEED = 0.005, SETTLE_MIN_S = 0.1, SETTLE_MAX_S = 4;
/** The most wall time (ms) one turn steps; the longest wait between turns and between frames. */
const TURN_MS = 30, PERIOD_MS = 16;
const SCENE_VERBS = ['grab', 'drag', 'release', 'track', 'untrack', 'motor', 'motors', 'act', 'assist', 'goal', 'face', 'mind', 'physiology', 'hold', 'let_go', 'status', 'event', 'ground'];
/** The verbs of a scene with people: `ghost { unit, on }` hides one or shows it again (docs/fpv-walker.md § decisions 5). */
const PEOPLE_VERBS = ['ghost'];
/** The host's own verb of a scene with policies: `policies { on }` turns them on or off (a person has the scene to themselves). */
const POLICY_VERBS = ['policies'];
/** The verbs that change the frame layout: taken only by a host opened with `layout` (a run ends where one is given). */
export const LAYOUT_VERBS = ['add_robot', 'remove_robot'];
/** A robot of joint actuators' verbs (a G1's: docs/g1.md § the command path). */
const G1_VERBS = ['pd', 'lowcmd', 'handcmd', 'arm_sdk', 'loco'];
/** The clock's verbs, given as commands so that a session records them with their principal. */
export const CLOCK_VERBS = ['run', 'pause', 'step', 'speed', 'reset'];
/** The engine's verbs that only read: an `inspect`, not a command, so they change nothing and are not recorded. */
const READ_VERBS = ['ops_state', 'ops_events'];
/** A world's key among the worlds kept at rest: sha256 of the build and its scene. */
export async function restKey(build, scene) {
    const bytes = new TextEncoder().encode(`${build}\n${JSON.stringify(scene)}`);
    return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
}
const messageOf = e => e instanceof Error ? e.message : String(e);
export function createSimHost({ post, importModule = url => import(url) }) {
    const now = () => performance.now();
    let booted = null, queue = [], rapier = null, scene = null, rest = false, store = null, layoutVerbs = false;
    // The world: its engine, what the scene module reads of it, its compiled scene.
    let engine = null, view = null, compiled = null, epoch = 0, carried = null, waiting = null, built = null;
    let running = false, speed = 1, timer = null, base = { wall: 0, steps: 0 }, taken = 0;
    let recording = false, recBuf = [], recTaxels = [], recOps = {}, lastFlush = 0, trail = [], skinned = false, pool = [];
    let lastPost = 0, lastStat = { wall: 0, steps: 0, sps: 0 }, delivered = true, owed = false;
    let settling = false, asleep = false, looking = false, key = null, keptAt = -1, stillFor = 0, unchecked = 0, lastCheck = 0;
    // The scene's policies, stepped with the engine (sim-policy-step.js), and the decisions not yet posted.
    let pol = null, acted = [];
    // A policy reads the files its spec names (a G1's walking policy: `models`), sent with the world.
    const policiesOf = e => (e.scene.policies?.length ? policySteps(e, { context: { models: built?.files ?? {} }, privilegedOracle: true }) : null);
    /** The decisions made since the last post, each with its commands together: the session records them. */
    function flushActed() {
        if (acted.length)
            post({ type: 'acted', epoch, decisions: acted.splice(0) });
    }
    const fail = (e, at = epoch) => post({ type: 'error', epoch: at, message: messageOf(e) });
    const rebase = () => { base = { wall: now(), steps: 0 }; };
    function frameBuffer() { return pool.pop() ?? new Float64Array(engine.frameSize); }
    function sendFrame() {
        if (!engine)
            return;
        if (!delivered) {
            owed = true;
            return;
        }
        delivered = false;
        owed = false;
        const t = now();
        lastPost = t;
        if (t - lastStat.wall > 500)
            lastStat = { wall: t, steps: engine.steps, sps: lastStat.wall ? (engine.steps - lastStat.steps) / ((t - lastStat.wall) / 1000) : 0 };
        // A scene with people says who of them are ghosts now (none drawn: docs/fpv-walker.md § decisions 5).
        const head = { type: 'frame', epoch, t: engine.t, step: engine.steps, taken, asleep, sps: lastStat.sps, ...(pol ? { policies: pol.view() } : {}), ...(engine.people.length ? { ghosts: [...engine.ghosts] } : {}) };
        if (view) {
            const v = view.view();
            // A view whose scene has people also carries the engine's frame: the page poses their skins by their bodies.
            if (v.withFrame) {
                const frame = engine.frame(frameBuffer());
                post({ ...head, view: v.view, frame }, [...(v.transfer ?? []), frame.buffer]);
                return;
            }
            post({ ...head, view: v.view }, v.transfer ?? []);
            return;
        }
        const sys = engine.layout.systems, stride = 1 + sys.reduce((n, y) => n + y.state.length, 0), tr = new Float64Array(trail.length * stride);
        trail.forEach((row, i) => tr.set(row, i * stride));
        trail = [];
        const frame = engine.frame(frameBuffer()), extras = engine.unrecordedGrids().map(g => ({ id: g.id, size: g.size, u: Float32Array.from(g.u) })), grab = engine.grab ? { point: engine.grab.point, target: engine.grab.target, force: engine.grab.force } : null;
        // What the recording leaves out but a viewer draws: unrecorded particle sets and the optics benches' rays.
        const particles = engine.unrecordedParticles(), optics = engine.opticsView();
        // What the robots' tactile skins read now (a viewer draws them on their faces).
        const taxels = skinned ? engine.tactile().map(({ robot, channel, kpa }) => ({ robot, channel, kpa })) : [];
        // Each rod end's connector state (world/sim-touch.js), for a scene whose rods name sockets: what Touch shows.
        const connectors = engine.socketGrids?.some(Boolean) ? engine.connectors() : [];
        // What the robots' sensing channels read now: the scene's policies wait on them (sim-policy-run.js).
        const sensors = engine.sensors();
        post({ ...head, frame, extras, particles, optics, grab, taxels, sensors, trail: tr, connectors }, [frame.buffer, tr.buffer, ...particles.map(p => p.data.buffer)]);
    }
    function flushRecords() {
        if (!recBuf.length && !Object.keys(recOps).length)
            return;
        const n = recBuf.length, all = new Float64Array(n * engine.frameSize);
        recBuf.forEach((f, i) => all.set(f, i * engine.frameSize));
        // The skins' readings at the same frames, on the same clock: the session appends them to the skins' streams.
        const taxels = recTaxels;
        recBuf = [];
        recTaxels = [];
        const ops = recOps;
        recOps = {};
        post({ type: 'records', epoch, n, frames: all, taxels, ops }, [all.buffer]);
    }
    const feel = () => { if (skinned)
        recTaxels.push(...engine.tactile().map(x => ({ ...x, t: engine.t }))); };
    /** Up to `n` steps, at most `budget` ms of them. Returns the steps taken. */
    function advance(n, budget = Infinity) {
        const start = now();
        let done = 0;
        while (done < n) {
            if (pol) {
                // The policies whose time has come decide on the world now; their commands take effect at this step.
                const d = pol.tick();
                if (d.length)
                    acted.push(...d);
            }
            engine.step();
            done++;
            taken++;
            const every = engine.steps % engine.recordEvery === 0;
            if (recording && every) {
                recBuf.push(engine.frame());
                feel();
            }
            // A plant's events (docs/formats.md § factories): kept for the run while it records, else let go.
            const ops = engine.drainOpsEvents();
            if (recording)
                for (const [k, ev] of Object.entries(ops))
                    (recOps[k] ??= []).push(...ev);
            // The systems' state at the recording rate since the last frame message: a chart of a fast system (a spike)
            // then does not sample at the display rate.
            if (every && engine.layout.systems.length) {
                const row = [engine.t];
                for (const y of engine.layout.systems)
                    for (const slot of engine.systems.find(x => x.spec.id === y.id).slots)
                        row.push(engine.vars[slot]);
                if (trail.length < 4096)
                    trail.push(row);
            }
            if (now() - start > budget)
                break;
        }
        return done;
    }
    function stop() { if (timer !== null)
        clearTimeout(timer); timer = null; }
    function schedule(delay = PERIOD_MS) {
        if (timer === null && engine && !asleep && !looking && (running || settling))
            timer = setTimeout(turn, delay);
    }
    function keepAtRest() {
        if (!store || !key || keptAt === taken)
            return;
        keptAt = taken;
        void store.put(key, restState(engine)).catch(() => undefined);
    }
    function wake() {
        stillFor = unchecked = 0;
        if (asleep) {
            asleep = false;
            rebase();
        }
        schedule(0);
    }
    /** Whether the steps just taken leave this world still for long enough; if so it sleeps. */
    function checkRest(stepsDone) {
        // A world with policies does not sleep: a policy may act at any moment of its time.
        if (!rest || recording || pol?.on)
            return false;
        unchecked += stepsDone * engine.dt;
        const t = now();
        if (t - lastCheck < PERIOD_MS)
            return false;
        lastCheck = t;
        stillFor = motion(engine) < STILL ? stillFor + unchecked : 0;
        unchecked = 0;
        if (stillFor < SETTLED_S)
            return false;
        asleep = true;
        keepAtRest();
        sendFrame();
        return true;
    }
    function settleTurn() {
        // Still means still after it has had time to fall: a cloth drawn at rest has no speed at its first step.
        const done = () => engine.t >= SETTLE_MAX_S || (engine.t >= SETTLE_MIN_S && clothSpeed(engine) <= SETTLE_SPEED), start = now();
        while (!(engine.steps % 24 === 0 && done()) && now() - start < TURN_MS)
            advance(1);
        flushActed();
        if (done()) {
            settling = false;
            rebase();
            sendFrame();
        }
        else
            post({ type: 'settling', epoch, taken, t: engine.t });
    }
    function clockTurn() {
        const t = now(), rate = engine.hz * speed, cap = Math.max(4, Math.ceil(engine.hz / 8));
        let due = Math.floor((t - base.wall) / 1000 * rate) - base.steps;
        if (due > cap) {
            // Behind real time: drop the debt, do not spiral.
            due = cap;
            base = { wall: t - due / rate * 1000, steps: 0 };
        }
        if (due > 0) {
            const did = advance(due, TURN_MS);
            base.steps += did;
            if (did < due)
                rebase();
            if (checkRest(did))
                return null;
        }
        flushActed();
        if (now() - lastPost >= PERIOD_MS)
            sendFrame();
        if (recBuf.length >= 3 || (recBuf.length && t - lastFlush > 100)) {
            flushRecords();
            lastFlush = t;
        }
        return Math.max(1, Math.min(PERIOD_MS, (base.steps + 1) / rate * 1000 - (now() - base.wall)));
    }
    function turn() {
        timer = null;
        if (!engine || asleep)
            return;
        let delay = PERIOD_MS;
        try {
            if (settling)
                settleTurn();
            else if (running) {
                delay = clockTurn();
                if (delay === null)
                    return;
            }
        }
        catch (e) {
            // A failure inside the loop stops the loop and reports it. It never dies silently in a timer.
            running = false;
            fail(e);
            return;
        }
        schedule(delay);
    }
    function drop(carry) {
        stop();
        if (view && carry)
            carried = view.carry?.() ?? null;
        engine?.dispose();
        engine = view = compiled = key = pol = null;
        acted = [];
        settling = asleep = looking = false;
        stillFor = unchecked = 0;
    }
    /** The scene built again and the save replayed into it (sim-save.js); the world changes only when that is exact. */
    function restore(state) {
        const fresh = new SimEngine(compiled.scene, { rapier, overrides: built.values, devices: built.devices });
        const done = restoreSim(fresh, state, { devices: built.devices });
        if (!done.ok) {
            fresh.dispose();
            return done;
        }
        stop();
        engine.dispose();
        engine = fresh;
        view = scene?.attach ? scene.attach(engine, compiled) : null;
        // The policies go on where the save left them: their own state and their clocks.
        pol = policiesOf(engine);
        if (pol && state.policies)
            pol.load(state.policies);
        acted = [];
        pool = [];
        trail = [];
        recBuf = [];
        recTaxels = [];
        stillFor = unchecked = 0;
        return done;
    }
    function capabilities() {
        return {
            verbs: [...SCENE_VERBS, ...(engine.people.length ? PEOPLE_VERBS : []), ...(pol ? POLICY_VERBS : []), ...(engine.pdMotors?.length ? G1_VERBS : []), ...(engine.particles.some(p => p.set.rod) ? ['seat'] : []), ...(engine.bodyList.some(b => b.spec.type === 'kinematic') ? ['move'] : []), ...(engine.robots?.length || layoutVerbs ? ROBOT_VERBS.filter(v => layoutVerbs || !LAYOUT_VERBS.includes(v)) : [])],
            rest: rest && motion(engine) !== Infinity && !pol,
            save: true,
            compile: !!scene?.compile
        };
    }
    function lookUp() {
        if (!rest || !store || motion(engine) === Infinity)
            return;
        const e = epoch;
        looking = true;
        void restKey(scene?.build ?? '', compiled.scene).then(async (k) => {
            if (e !== epoch)
                return undefined;
            key = k;
            return store.get(k).catch(() => undefined);
        }).then(state => {
            if (e !== epoch || !engine)
                return;
            looking = false;
            const found = !!state && startAtRest(engine, state);
            if (found) {
                settling = false;
                asleep = true;
                keptAt = taken;
            }
            post({ type: 'kept', epoch, kept: found });
            if (found)
                sendFrame();
            schedule();
        }, err => {
            if (e !== epoch)
                return;
            looking = false;
            fail(err);
            schedule();
        });
    }
    function build(m, world) {
        drop(true);
        epoch = m.epoch;
        compiled = world;
        built = { values: m.values ?? {}, devices: m.devices ?? {}, files: m.files ?? {} };
        engine = new SimEngine(world.scene, { rapier, overrides: built.values, devices: built.devices });
        view = scene?.attach ? scene.attach(engine, world) : null;
        pol = policiesOf(engine);
        acted = [];
        const resumed = view?.resume ? view.resume(carried ?? new Map()) : true;
        // What the scene module carried over from the world before is written into this one: a save replays it.
        if (view?.resume && carried?.size)
            engine.history.push({ step: engine.steps, start: restState(engine) });
        settling = rest && !!m.settle && !resumed;
        if (!rest)
            running = false;
        pool = [];
        recBuf = [];
        recTaxels = [];
        trail = [];
        recording = false;
        skinned = engine.tactileChannels().length > 0;
        lastStat = { wall: 0, steps: 0, sps: 0 };
        delivered = true;
        owed = false;
        keptAt = -1;
        taken = 0;
        rebase();
        postLoaded();
        if (!settling)
            sendFrame();
        lookUp();
        schedule();
    }
    function postLoaded(changed) {
        post({ type: 'loaded', epoch, ...(changed ? { scene: packScene(changed) } : {}), layout: engine.layout, hz: engine.hz, values: engine.values, tactile: engine.tactileChannels(), settling, info: view?.info?.() ?? null, capabilities: capabilities() });
    }
    /** What a grader reads of the world now (millimetres): every body's position, each robot's tool point, joints and hold. */
    function describe() {
        const f = engine.frame(), L = engine.layout;
        return {
            objects: layoutBodies(L).map(b => ({ name: b.id, world: placeOf(b, f).p.map(v => v * 1000), fixed: ['fixed', 'kinematic'].includes(engine.bodies.get(b.id).spec.type) })),
            // Each joint's angle, its speed and its range (radians, or metres for a slide; null for an end it has not):
            // what a controller needs to command it, since a target out of its range is refused, never clamped.
            robots: engine.robots.map(r => ({ id: r.id, device: r.entry.device, sites: [{ name: 'ee', world: r.fk.tool.p.map(x => x * 1000) }], joints: Object.fromEntries(r.model.joints.map(j => [j.name, r.state.q[j.index]])), velocities: Object.fromEntries(r.model.joints.map(j => [j.name, r.state.qd[j.index]])), ranges: Object.fromEntries(r.model.joints.map(j => [j.name, [Number.isFinite(j.lo) ? j.lo : null, Number.isFinite(j.hi) ? j.hi : null]])), held: r.held?.body.id ?? null })),
            frame: f
        };
    }
    /** A clock verb given as a command: done as its message is, answered with the step it took effect at. */
    function clockCommand(cmd) {
        const at = { step: engine.steps, t: engine.t };
        if (cmd.verb === 'speed' && !(Number.isFinite(cmd.x) && cmd.x > 0 && cmd.x <= 64))
            throw Error('speed x is a number from 0 to 64');
        if (cmd.verb === 'step')
            handle({ type: 'step', n: Math.max(1, Math.min(100000, Math.floor(cmd.n ?? 1))) });
        else if (cmd.verb === 'reset') {
            // A new start from step 0: a recorded run ends here (a run's time goes one way), so recording stops.
            flushRecords();
            recording = false;
            handle({ type: 'reset' });
            return { step: 0, t: 0 };
        }
        else
            handle({ type: cmd.verb, ...(cmd.verb === 'speed' ? { x: cmd.x } : {}) });
        return at;
    }
    /** A robot joins or leaves: the frames before it go to the run they belong to, and the host says its new layout. */
    function layoutCommand(cmd) {
        flushRecords();
        recording = false;
        const r = engine.apply(cmd);
        // The policies read the frame by its layout: made again for the new one, each going on from its own state.
        const carriedPolicies = pol?.save();
        pol = policiesOf(engine);
        if (pol && carriedPolicies)
            pol.load(carriedPolicies);
        pool = [];
        recBuf = [];
        recTaxels = [];
        skinned = engine.tactileChannels().length > 0;
        return r;
    }
    function compileWaiting() {
        const m = waiting;
        waiting = null;
        if (!m)
            return;
        let world;
        try {
            world = scene.compile(m.source);
        }
        catch (e) {
            fail(e, m.epoch);
            return;
        }
        // The page's copy with its hull points packed: it draws the world and never reads them (domain/world/sim-packed.js).
        post({ type: 'compiled', epoch: m.epoch, compiled: packCompiled(world) });
        build(m, world);
    }
    function load(m) {
        if (m.source === undefined) {
            waiting = null;
            build(m, unpackCompiled(m.compiled));
            return;
        }
        if (!scene?.compile)
            throw Error('this session has no scene module that compiles a source');
        // Compiled a task later, so a newer load already sent replaces this one before its compile starts.
        if (!waiting)
            setTimeout(() => { try {
                compileWaiting();
            }
            catch (e) {
                fail(e);
            } }, 0);
        waiting = m;
    }
    async function open(m) {
        const mod = await importModule(m.rapierUrl);
        rapier = mod.default ?? mod;
        await rapier.init();
        scene = m.moduleUrl ? await importModule(m.moduleUrl) : null;
        rest = !!m.rest;
        layoutVerbs = !!m.layout;
        store = rest ? scene?.keptStore?.() ?? null : null;
    }
    function handle(m) {
        const t = m.type;
        if (t === 'load')
            load(m);
        else if (t === 'unload') {
            waiting = null;
            drop(!m.forget);
            if (m.forget)
                carried = null;
        }
        else if (t === 'run') {
            if (!running) {
                running = true;
                rebase();
            }
            schedule(0);
        }
        else if (t === 'pause') {
            running = false;
            if (!settling)
                stop();
            if (engine) {
                flushActed();
                flushRecords();
                if (!settling)
                    sendFrame();
            }
        }
        else if (t === 'speed') {
            speed = Math.max(0.01, Math.min(64, m.x));
            rebase();
        }
        else if (t === 'took') {
            if (m.buffer?.byteLength && engine && m.buffer.byteLength === engine.frameSize * 8 && pool.length < 8)
                pool.push(new Float64Array(m.buffer));
            delivered = true;
            if (owed)
                sendFrame();
        }
        else if (t === 'command' && m.cmds) {
            // A batch (one decision's commands): each applied at the same step, each answered on its own.
            try {
                if (!engine || m.epoch !== epoch)
                    throw Error('the simulation these commands were for has been replaced');
                if (!Array.isArray(m.cmds) || m.cmds.some(c => [...CLOCK_VERBS, ...LAYOUT_VERBS, ...POLICY_VERBS].includes(c?.verb)))
                    throw Error('a batch of commands holds the scene\'s verbs only: the clock, a robot that joins or leaves and the policies are given one at a time');
                const at = { step: engine.steps, t: engine.t }, results = m.cmds.map(cmd => {
                    try {
                        const r = engine.apply(cmd);
                        return { step: r.step, t: r.t, ...(r.effective ? { effective: r.effective } : {}), ...(r.state ? { state: r.state } : {}) };
                    }
                    catch (e) {
                        return { error: messageOf(e) };
                    }
                });
                post({ type: 'applied', id: m.id, step: at.step, t: at.t, results });
                wake();
            }
            catch (e) {
                post({ type: 'rejected', id: m.id, error: messageOf(e) });
            }
        }
        else if (t === 'command') {
            try {
                if (!engine || m.epoch !== epoch)
                    throw Error('the simulation this command was for has been replaced');
                const verb = m.cmd?.verb, layout = LAYOUT_VERBS.includes(verb);
                if (POLICY_VERBS.includes(verb)) {
                    if (!pol)
                        throw Error('policies: this scene declares no policies');
                    if (typeof m.cmd.on !== 'boolean')
                        throw Error('policies needs on: true or false');
                    pol.on = m.cmd.on;
                    post({ type: 'applied', id: m.id, step: engine.steps, t: engine.t });
                    wake();
                    return;
                }
                if (layout && !layoutVerbs)
                    throw Error(`${verb}: a robot joins or leaves this world's scene in its file; this session's run keeps its robots`);
                const r = CLOCK_VERBS.includes(verb) ? clockCommand(m.cmd) : layout ? layoutCommand(m.cmd) : engine.apply(m.cmd), read = m.read !== undefined ? view?.read?.(m.read) : undefined;
                post({ type: 'applied', id: m.id, step: r.step, t: r.t, ...(r.effective ? { effective: r.effective } : {}), ...(r.state ? { state: r.state } : {}), ...(read !== undefined ? { read } : {}) });
                if (layout) {
                    postLoaded(engine.scene);
                    delivered = true;
                    sendFrame();
                }
                wake();
            }
            catch (e) {
                post({ type: 'rejected', id: m.id, error: messageOf(e) });
            }
        }
        else if (t === 'inspect') {
            try {
                if (!engine || m.epoch !== epoch)
                    throw Error('the simulation this question was for has been replaced');
                if (m.cmd?.verb === 'describe') {
                    post({ type: 'applied', id: m.id, step: engine.steps, t: engine.t, state: describe() });
                    return;
                }
                if (!READ_VERBS.includes(m.cmd?.verb))
                    throw Error(`${m.cmd?.verb} changes the simulation: give it as a command`);
                const r = engine.apply(m.cmd);
                post({ type: 'applied', id: m.id, step: r.step, t: r.t, ...(r.state ? { state: r.state } : {}), ...(r.read !== undefined ? { read: r.read } : {}) });
            }
            catch (e) {
                post({ type: 'rejected', id: m.id, error: messageOf(e) });
            }
        }
        else if (t === 'save' || t === 'restore') {
            try {
                if (!engine)
                    throw Error('no simulation is loaded');
                if (t === 'save') {
                    flushActed();
                    post({ type: 'saved', id: m.id, state: { ...saveSim(engine), ...(pol ? { policies: pol.save() } : {}) } });
                }
                else {
                    if (recording)
                        throw Error('a recorded run keeps its own time: restore into a session that is not recording');
                    const ok = restore(m.state);
                    post({ type: 'restored', id: m.id, ok: ok.ok, ...(ok.ok ? {} : { reason: ok.reason }) });
                    if (ok.ok) {
                        asleep = false;
                        wake();
                        rebase();
                        delivered = true;
                        sendFrame();
                    }
                }
            }
            catch (e) {
                post({ type: 'rejected', id: m.id, error: messageOf(e) });
            }
        }
        else if (t === 'devices') {
            // Definitions a robot that joins names: given to the engine (its history says so) and kept for a restore.
            if (!engine)
                throw Error('no simulation is loaded');
            for (const [ref, def] of Object.entries(m.devices ?? {}))
                engine.provide(ref, def);
            built = { ...built, devices: { ...built.devices, ...m.devices } };
        }
        else if (t === 'close') {
            waiting = null;
            drop(false);
        }
        else if (!engine)
            throw Error('no simulation is loaded');
        else if (t === 'step') {
            advance(m.n ?? 1);
            flushActed();
            flushRecords();
            delivered = true;
            sendFrame();
        }
        else if (t === 'reset') {
            engine.reset();
            pol = policiesOf(engine);
            acted = [];
            recBuf = [];
            recTaxels = [];
            taken = 0;
            stillFor = unchecked = 0;
            rebase();
            if (!settling)
                sendFrame();
        }
        else if (t === 'record') {
            recording = !!m.on;
            // Step 0 of a recording is the complete state when it starts; a run that moved here goes on (`first: false`).
            if (recording && m.first !== false) {
                recBuf.push(engine.frame());
                feel();
            }
            else
                flushRecords();
        }
        else if (t === 'bench') {
            const t0 = now();
            engine.run(m.steps);
            post({ type: 'benched', steps: m.steps, ms: now() - t0 });
        }
    }
    function safely(m) {
        try {
            handle(m);
        }
        catch (e) {
            fail(e, m.epoch ?? epoch);
        }
    }
    return {
        /** One message of the session. Messages that arrive while the engine's module loads wait for it, in order. */
        receive(m) {
            if (m.type === 'forecast') {
                try {
                    post({ type: 'forecasted', id: m.id, result: forecastOps(m.ask) });
                }
                catch (e) {
                    post({ type: 'rejected', id: m.id, error: messageOf(e) });
                }
            }
            else if (m.type === 'cell') {
                // `record`: the answer is { measured, frames } (every recorded frame, one Float64Array), so the page
                // writes the cell's own run of the stepping that measured it.
                const { rapierUrl, record = false, ...ask } = m.ask;
                Promise.resolve(rapierUrl ? importModule(rapierUrl) : null)
                    .then(async mod => {
                        const physics = mod ? mod.default ?? mod : undefined, rows = record ? [] : null;
                        await physics?.init?.();
                        const measured = measureCell({ ...ask, rapier: physics, frames: rows });
                        if (!rows)
                            return { result: measured, transfer: [] };
                        const size = rows[0]?.length ?? 0, frames = new Float64Array(rows.length * size);
                        rows.forEach((r, i) => frames.set(r, i * size));
                        return { result: { measured, frames }, transfer: [frames.buffer] };
                    })
                    .then(({ result, transfer }) => post({ type: 'measured', id: m.id, result }, transfer), e => post({ type: 'rejected', id: m.id, error: messageOf(e) }));
            }
            else if (m.type === 'open') {
                queue = [];
                drop(false);
                carried = null;
                booted = false;
                open(m).then(() => { booted = true; for (const q of queue.splice(0))
                    safely(q); }, e => { queue = []; post({ type: 'error', message: `the simulation engine did not start: ${messageOf(e)}`, fatal: true }); });
            }
            else if (booted)
                safely(m);
            else
                queue.push(m);
        },
        /** What a test reads: the steps taken in this world, whether it sleeps or settles, and its scene time. */
        state: () => ({ steps: taken, asleep, settling, looking, t: engine?.t ?? 0, epoch, scheduled: timer !== null, motion: engine ? motion(engine) : 0 })
    };
}
/**
 * A host in this thread behind the same port a Worker gives the session (`postMessage`, `onmessage`, `terminate`): for a
 * test, and for a place that has no worker. `host` is the host, for what a test reads.
 */
export function hostPort(options = {}) {
    const host = createSimHost({ ...options, post: m => queueMicrotask(() => port.onmessage?.({ data: m })) });
    const port = { onmessage: null, host, postMessage: m => queueMicrotask(() => host.receive(m)), terminate: () => host.receive({ type: 'close' }) };
    return port;
}
