/**
 * THE SIMULATION SESSION (docs/formats.md § the simulation session): one running simulation, whatever draws it and
 * whoever acts in it. The simulation editor, the world view and the 3D viewport all open one. A person and an agent give
 * the same commands, and each is recorded with its principal before the engine receives it.
 *
 *   const s = openSimSession({ scene, values, devices, principal, run, workerUrl, rapierUrl, onFrame })
 *   await s.start()                          the engine, from step 0 (again: a restart, which closes the run so far)
 *   await s.command('grab', { body, local, target })   → { step, t, effective?, read? } | { error }
 *   await s.commands([cmd, …], { by })        one decision's commands, recorded together, applied at one step
 *
 * The scene's own policies run in the host beside the engine (sim-policy-step.js): what they do arrives as `acted`, and
 * is recorded here with each policy as its principal, like any command.
 *   s.play() s.pause() s.step(n) s.speed(x)  the clock
 *   s.capabilities()                         { verbs, rest, save, compile, record }
 *   await s.say({ from, text })              a line of the run's conversation (the first opens the run)
 *   const state = await s.save(); await s.restore(state)
 *   await s.close(reason)
 *
 * Frames: `onFrame(m)` hears the newest; the next is sent only after it returns, so a slow page sees fewer frames, never
 * older ones. The host behind the port (sim-host.js, in a Worker by sim-worker.js) owns the engine, so nothing here names
 * a solver. `load` replaces the world in the same host, for a surface that rebuilds it as a document is edited.
 */
import { startSimRun } from './sim-run.js';
import { admitCommand, sceneAgents } from '../../domain/world/sim-agents.js';
import { message } from '../../domain/world/runs.js';
import { commandRecord } from '../../domain/world/sim.js';
import { unpackCompiled } from '../../domain/world/sim-packed.js';
const LITTLE = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
/** How many commands, and lines of conversation, a session with no run remembers. */
const COMMAND_LOG = 1000;
const STALE = 'the simulation was replaced before this command was sent';
/** A world steps at least this share of what its clock asks, or it is behind. */
const PACE = 0.8;
/** How long a page may stay behind before its session moves to a server place, and how often, away, it checks back. */
const BEHIND_MS = 3000, BACK_EVERY_MS = 10000;
/** Away, the page takes its session back when it steps a second of the scene in this share of a second. */
const BACK_SHARE = 0.5;
/** After a place refused a move, how long before the session tries again. */
const REFUSED_MS = 60000;
/** How long a server place may take to open and load the scene (the page goes on meanwhile), and then to take the
 *  saved state (the page waits): a place that has not answered by then is let go, and the page goes on where it was. */
const OPEN_MS = 5 * 60000, MOVE_MS = 30000;
/**
 * `scene`: the validated scene. `values`: parameter values. `devices()`: the definitions its robots name. `files()`:
 * the other files its policies read, { <ref as the scene writes it>: bytes } (a G1's walking policy, sim-locomotion.js).
 * `principal()`: who acts now (person:<id> | agent:<id>).
 * `run`: { sink(), of(), ofRef?(), title?, description?, replica?, thread?, from?(), settings?, seal?() }: what the first play or command
 * records into (`sink()` null: a run in memory, which says so). `from()`: the run and time a branch goes on from; `settings`: what its simulator records beside the scene's (a branch's place); `thread`: the thread a run on a thread names; `seal()`: the key a host seals its records with (RunWriter's `seal`). Without `run` nothing is written, and commands are kept in `commandLog()`.
 * A run ends where its world starts again (a load, a reset) and where its frame layout changes: `layout: true` lets a
 * robot join or leave while the world runs (`add_robot` after `provide`, `remove_robot`), and the next run goes on `from` it.
 * `workerUrl` + `WorkerClass`, or `port()`: where the host is. `rapierUrl`: the engine's module. `moduleUrl`: the
 * surface's scene module (sim-host.js). `rest`: the world sleeps when settled, and keeps its rest.
 * `admit(scene, by, cmd)`: null, or why `by` may not give `cmd` (default: the scene's grants, world/sim-agents.js
 * admitCommand: an agent the scene attaches to its units gives what they cover). A refusal is recorded like the
 * engine's, and never sent.
 * `away`: { kind, port: async () => port }: a server place the session moves to when its own host falls behind its clock
 * (PACE of its steps for `behindMs`), and from which it comes back when its own host keeps up again (a bench every
 * `backEveryMs`). The move is a save and an exact restore (sim-save.js): the run, the clock and the world go on as they
 * were; `onPlace({ place, moving?, why?, refused? })` says where it runs.
 * Listeners: onFrame(m), onCommand({ verb, …body, by, step | error }), onRun(run | null), onStatus(m: settling | kept),
 * onSay(record) (a line of the conversation), onError(e) (the run could not be written), onFail(e) (the engine stopped
 * or did not start).
 */
export function openSimSession({ scene, values = {}, devices = async () => ({}), files = async () => ({}), principal, run: runOf = null, admit = admitCommand, workerUrl, rapierUrl, moduleUrl = null, rest = false, layout: layoutVerbs = false, WorkerClass = globalThis.Worker, port: makePort = null, away = null, behindMs = BEHIND_MS, backEveryMs = BACK_EVERY_MS, openMs = OPEN_MS, moveMs = MOVE_MS, onFrame = () => { }, onCommand = () => { }, onRun = () => { }, onStatus = () => { }, onSay = () => { }, onPlace = () => { }, onError = () => { }, onFail = () => { } }) {
    if (!LITTLE)
        throw Error('simulation frames are little-endian; this machine is not');
    // `scene`: the scene the world runs now: as given, or as the host compiled it from a `source`.
    const S = { scene, compiled: null, defs: {}, overrides: values, refusedAt: 0, place: 'here', here: null, moving: false, behindSince: 0, backTimer: null, opening: null, port: null, epoch: 0, seq: 0, loading: null, pending: new Map(), rec: null, chain: Promise.resolve(), queuedDrag: null, continues: null, log: [], chat: [], latest: null, grabbed: null, running: false, closed: false, speed: 1, layout: null, hz: 0, sps: 0, tactile: [], values: {}, caps: null };
    const frameListeners = new Set([onFrame]), sayListeners = new Set([onSay]);
    function post(m, transfer = []) { if (!S.closed)
        port().postMessage(m, transfer); }
    function port() {
        if (S.port)
            return S.port;
        return S.port = wire(makePort ? makePort() : new WorkerClass(workerUrl, { type: 'module' }));
    }
    /** A host's port, opened: its messages heard as this session's while it is the session's port. */
    function wire(p) {
        p.onmessage = e => receive(e, p);
        p.onerror = e => { if (p === S.port) failed(Error(e.message || 'the simulation worker failed'), true); };
        p.postMessage({ type: 'open', rapierUrl, moduleUrl, rest, layout: layoutVerbs });
        p.postMessage({ type: 'speed', x: S.speed });
        return p;
    }
    function dropPort() {
        S.port?.terminate();
        S.port = null;
        stopAway();
        for (const p of S.pending.values())
            p.reject(Error('simulation closed'));
        S.pending.clear();
    }
    function finishLoad(value) { const l = S.loading; S.loading = null; l?.resolve(value); }
    function failed(e, fatal = false) {
        if (fatal)
            dropPort();
        const l = S.loading;
        S.loading = null;
        if (l)
            l.reject(e);
        else
            onFail(e);
    }
    function request(m) {
        return new Promise((resolve, reject) => {
            if (S.closed)
                return reject(Error('simulation closed'));
            const id = ++S.seq;
            S.pending.set(id, { resolve, reject });
            post({ ...m, id });
        });
    }
    function receive({ data: m }, from = S.port) {
        // A host the session has moved away from says nothing more to it (its answers to a request still arrive).
        const current = from === S.port, mine = m.epoch === S.epoch && current;
        if (m.type === 'frame') {
            const old = S.latest;
            try {
                if (mine) {
                    S.latest = m;
                    S.sps = m.sps;
                    for (const f of frameListeners)
                        f(m);
                    watchPace(m);
                }
            }
            finally {
                const buffer = mine ? old?.frame?.buffer : undefined;
                from?.postMessage({ type: 'took', ...(buffer?.byteLength ? { buffer } : {}) }, buffer?.byteLength ? [buffer] : []);
            }
        }
        else if (m.type === 'compiled') {
            if (mine) {
                S.compiled = m.compiled;
                if (m.compiled?.scene)
                    S.scene = m.compiled.scene;
                S.loading?.onCompiled?.(m.compiled);
            }
        }
        else if (m.type === 'loaded') {
            if (!mine)
                return;
            Object.assign(S, { layout: m.layout, hz: m.hz, tactile: m.tactile ?? [], values: m.values, caps: m.capabilities });
            // A robot joined or left: the host says the scene its world runs now.
            if (m.scene)
                S.scene = m.scene;
            S.loading?.onLoaded?.(m);
            finishLoad(api);
        }
        else if (m.type === 'settling' || m.type === 'kept') {
            if (mine)
                onStatus(m);
        }
        else if (m.type === 'acted') {
            if (mine)
                recordActed(m.decisions);
        }
        else if (m.type === 'records') {
            const rec = S.rec;
            if (mine && rec?.run.recorded) {
                const bytes = new Uint8Array(m.frames.buffer), taxels = m.taxels ?? [];
                S.chain = S.chain.then(async () => { await rec.frames(bytes); await rec.taxels(taxels); await rec.ops(m.ops ?? {}); }).catch(e => { onError(e); if (S.port)
                    post({ type: 'record', on: false }); });
            }
        }
        else if (m.type === 'applied' || m.type === 'rejected' || m.type === 'saved' || m.type === 'restored' || m.type === 'benched') {
            const key = m.type === 'benched' ? 'bench' : m.id, p = S.pending.get(key);
            S.pending.delete(key);
            if (m.type === 'rejected')
                p?.reject(Error(m.error));
            else
                p?.resolve(m);
        }
        else if (m.type === 'error') {
            if (m.epoch === undefined || mine)
                failed(Error(m.message), !!m.fatal);
        }
    }
    /** A command's line in the log of a session with no run. */
    function logLine(cmd, by, r) {
        S.log.push({ ...cmd, by, ...(r.error !== undefined ? { error: r.error } : { step: r.step }) });
        if (S.log.length > COMMAND_LOG)
            S.log.shift();
    }
    /**
     * What the scene's policies did in the host (sim-policy-step.js): each decision's commands recorded together, with
     * its policy as principal. They took effect at the decision's step, where the policy decided on the world as it was
     * (a refusal, the engine's or its grant's, is recorded as one).
     */
    function recordActed(decisions) {
        const epoch = S.epoch;
        S.chain = S.chain.then(async () => {
            if (epoch !== S.epoch)
                return;
            const rec = await ensureRun();
            for (const d of decisions) {
                const cmds = d.commands.map(c => c.cmd), answers = d.commands.map(c => (c.error !== undefined ? { error: c.error } : { step: d.step, t: d.t }));
                if (rec)
                    await rec.commands(cmds, async () => answers, { by: d.by });
                else
                    cmds.forEach((cmd, i) => logLine(cmd, d.by, answers[i]));
                cmds.forEach((cmd, i) => onCommand({ ...cmd, by: d.by, ...(answers[i].error !== undefined ? { error: answers[i].error } : { step: d.step }) }));
            }
        }).catch(e => onError(e));
    }
    /**
     * Several commands of one principal (one decision) recorded together, then sent as one message and applied at one
     * step: → each one's answer ({ step, t, effective? } or { error }). A command its principal holds no grant for is
     * refused here, after it is recorded, and not sent. The scene's verbs only: the clock, a robot that joins or leaves
     * and `policies` go one at a time (`command`).
     */
    function commands(list, { by = principal?.(), opens = true } = {}) {
        const epoch = S.epoch;
        const done = S.chain.then(async () => {
            if (epoch !== S.epoch || !S.port || (runOf && opens && !S.layout))
                return list.map(() => ({ error: STALE }));
            const refused = list.map(c => admit?.(S.scene, by, c) ?? null);
            const sendAll = async cmds => {
                const sent = cmds.filter((_, i) => !refused[i]);
                let results = [];
                try {
                    results = sent.length ? (await request({ type: 'command', epoch, cmds: sent })).results : [];
                }
                catch (e) {
                    results = sent.map(() => ({ error: e.message }));
                }
                let k = 0;
                return cmds.map((_, i) => (refused[i] ? { error: refused[i] } : results[k++]));
            };
            const rec = opens ? await ensureRun() : S.rec;
            const rs = rec ? await rec.commands(list, sendAll, { by }) : await sendAll(list);
            list.forEach((cmd, i) => {
                if (!rec)
                    logLine(cmd, by, rs[i]);
                onCommand({ ...cmd, by, ...(rs[i].error !== undefined ? { error: rs[i].error } : { step: rs[i].step }) });
            });
            return rs;
        }).catch(e => { onError(e); return list.map(() => ({ error: e.message })); });
        S.chain = done;
        return done;
    }
    /** The run, made by the first play or command. A play and a command at once make one run. */
    function ensureRun() {
        if (S.rec || !runOf || !S.layout)
            return Promise.resolve(S.rec);
        return S.opening ??= (async () => {
            // Each skin of the robots is a stream of the run, with the channel its definition declares.
            const defs = S.tactile.length ? await devices() : {};
            const tactile = S.tactile.map(t => ({ ...t, channel: defs[t.device].channels.find(c => c.id === t.channel) }));
            const from = S.continues ?? runOf.from?.();
            S.continues = null;
            S.rec = await startSimRun(runOf.sink(), { of: runOf.of(), ofRef: runOf.ofRef?.(), scene: S.scene, values: S.values, principal: principal(), title: runOf.title, description: runOf.description, replica: runOf.replica, tactile, agents: sceneAgents(S.scene).map(a => a.id),
                ...(from ? { from } : {}), ...(runOf.thread ? { thread: runOf.thread } : {}), ...(runOf.settings ? { settings: runOf.settings } : {}), ...(runOf.seal ? { seal: await runOf.seal() } : {}) });
            onRun(S.rec);
            // A run in memory keeps no frames, so the host need not send them, and the world may still sleep.
            if (S.rec.run.recorded)
                post({ type: 'record', on: true });
            return S.rec;
        })().finally(() => { S.opening = null; });
    }
    function closeRun(reason) {
        const r = S.rec;
        S.rec = null;
        onRun(null);
        if (r)
            S.chain = S.chain.then(() => r.close({ reason })).catch(e => onError(e));
    }
    /** Send one command to the host: { step, t, effective?, read? }, or a throw with the engine's reason. */
    async function send(cmd, epoch, read) {
        const r = await request({ type: 'command', epoch, cmd, ...(read !== undefined ? { read } : {}) });
        return { step: r.step, t: r.t, ...(r.effective ? { effective: r.effective } : {}), ...(r.state ? { state: r.state } : {}), ...(r.read !== undefined ? { read: r.read } : {}) };
    }
    /** A run that ends where its world changes under it: closed, and the next one goes on `from` it when it `continues`. */
    function endRun(reason, continues = null) {
        const r = S.rec;
        if (!r)
            return;
        closeRun(reason);
        if (continues)
            S.continues = { run: `../${r.run.id}`, t: new Date(Date.parse(r.run.run.started) + continues.t * 1000).toISOString() };
    }
    /** What a command did to the run it was given in: a reset starts the world again, a robot that joins or leaves another layout. */
    function afterCommand(cmd, r) {
        if (cmd.verb === 'run')
            S.running = true;
        else if (cmd.verb === 'pause' || cmd.verb === 'step')
            S.running = false;
        else if (cmd.verb === 'reset')
            endRun('reset');
        else if (cmd.verb === 'add_robot')
            endRun(`robot ${cmd.id} joined`, r);
        else if (cmd.verb === 'remove_robot')
            endRun(`robot ${cmd.robotId ?? cmd.id} left`, r);
    }
    /**
     * A command of a principal: recorded with `by` (default: the page's principal), then sent. Resolves with the step it
     * took effect at, or { error } when the engine refused it (recorded too, never retried). `read`: a question for the
     * scene module, answered in the same instant the command took effect. `opens: false`: a command that does not open a
     * run; with none open it is kept in `commandLog()`. A drag still waiting to be sent is replaced by a newer one: only
     * what reaches the engine is recorded, and the hand never falls behind. The clock's verbs (run, pause, step, speed,
     * reset) are commands too, so that a principal's clock is recorded. `said`: fields recorded with the command and not
     * sent (who asked, when a program records). `act()`: what the command does instead of the host (a load), → { step, t }.
     */
    function command(verb, body = {}, { by = principal?.(), read, opens = true, said = {}, act = null } = {}) {
        const cmd = { verb, ...body }, epoch = S.epoch;
        if (verb === 'drag' && S.queuedDrag?.epoch === epoch) {
            S.queuedDrag.cmd = cmd;
            S.queuedDrag.by = by;
            return S.queuedDrag.done;
        }
        const entry = { cmd, by, epoch, done: null };
        if (verb === 'drag')
            S.queuedDrag = entry;
        entry.done = S.chain = S.chain.then(async () => {
            if (S.queuedDrag === entry)
                S.queuedDrag = null;
            // A session that records has no unrecorded way to the engine.
            if (entry.epoch !== S.epoch || !S.port || (runOf && opens && !S.layout))
                return { error: STALE };
            const now = entry.cmd, who = entry.by;
            // A command its principal holds no grant for is refused here, after it is recorded, and never sent.
            const gated = c => { const no = admit?.(S.scene, who, c); if (no)
                throw Error(no); return act ? act() : send(c, epoch, read); };
            try {
                const rec = opens ? await ensureRun() : S.rec;
                let r;
                if (rec)
                    r = await rec.command({ ...now, ...said }, c => gated(now), { by: who });
                else {
                    const line = { ...commandRecord(now), ...said, by: who };
                    S.log.push(line);
                    if (S.log.length > COMMAND_LOG)
                        S.log.shift();
                    try {
                        r = await gated(now);
                        line.step = r.step;
                    }
                    catch (e) {
                        line.error = e.message;
                        throw e;
                    }
                }
                afterCommand(now, r);
                onCommand({ ...now, by: who, step: r.step });
                return r;
            }
            catch (e) {
                onCommand({ ...now, by: who, error: e.message });
                return { error: e.message };
            }
        }).catch(e => { onError(e); return { error: e.message }; });
        return entry.done;
    }
    /**
     * Replace the world in this host. `compiled`: { scene, … } as the scene module reads it, or `source`: what the scene
     * module compiles there. `settle`: a world that starts anew settles out of sight first. Resolves with the session when
     * it is loaded, or null when a newer load replaced it. `onCompiled(compiled)` and `onLoaded(m)` hear this load only.
     */
    function load({ compiled, source, settle = false, values: given = values, devices: defs = {}, files: fls = S.files ?? {}, onCompiled, onLoaded }) {
        // Another world is another run: the frames of one run share one layout.
        if (S.rec || S.opening)
            void (S.opening ?? Promise.resolve()).then(() => closeRun('the world was built again'));
        if (compiled?.scene)
            S.scene = compiled.scene;
        // What a host the session moves to loads: the compiled world (a source's arrives as `compiled`) and its inputs.
        S.compiled = compiled ?? null;
        S.defs = defs;
        S.files = fls;
        S.overrides = given;
        const epoch = ++S.epoch;
        S.latest = null;
        S.grabbed = null;
        S.layout = S.caps = null;
        S.loading?.resolve(null);
        return new Promise((resolve, reject) => {
            S.loading = { resolve, reject, onCompiled, onLoaded };
            post({ type: 'load', epoch, settle, values: given, devices: defs, files: fls, ...(source !== undefined ? { source } : { compiled }) });
        });
    }
    /**
     * A line of the run's conversation (`streams/chat@<replica>/`, a `note` { from, text, to? }): a person's or an
     * agent's; `to` names whom it is for (`agent:<id>`), none: everyone in the run.
     * The first line opens the run, as a first command does: the scene's run is its conversation's run. Without a run
     * to record into, the line is kept in `conversation()` and written nowhere.
     */
    async function say({ from = principal?.(), text, to }) {
        const line = message({ from, text, ...(to?.length ? { to } : {}) });
        const rec = await ensureRun();
        let record;
        if (rec)
            record = await rec.run.note(line);
        else {
            record = { t: new Date().toISOString(), ...line };
            S.chat.push(record);
            if (S.chat.length > COMMAND_LOG)
                S.chat.shift();
        }
        for (const f of sayListeners)
            f(record);
        return record;
    }
    // ── Where the session runs (docs/formats.md § where a session runs, "a page that falls behind"). ──
    /** Behind its clock (its steps a second under PACE of what the clock asks) for `behindMs`: it moves away. */
    function watchPace(m) {
        if (!away || S.moving || S.place !== 'here' || !S.running || !(m.sps > 0) || !S.hz || Date.now() - S.refusedAt < REFUSED_MS)
            return;
        const keeps = m.sps >= PACE * S.hz * S.speed, t = Date.now();
        if (keeps) {
            S.behindSince = 0;
            return;
        }
        S.behindSince ||= t;
        if (t - S.behindSince >= behindMs) {
            S.behindSince = 0;
            void relocate('away', `this page stepped ${Math.round(m.sps)} of the ${Math.round(S.hz * S.speed)} steps a second its clock asks`);
        }
    }
    function stopAway() {
        clearInterval(S.backTimer);
        S.backTimer = null;
        S.here?.terminate();
        S.here = null;
        S.place = 'here';
    }
    /** A message of `p` and its answer, outside the session's own requests (a host it is not using now). */
    function ask(p, m, answer) {
        return new Promise((resolve, reject) => {
            const prev = p.onmessage;
            p.onmessage = e => {
                // A frame it sends meanwhile is taken, so the next one is sent once the session hears this host again.
                if (e.data.type === 'frame')
                    p.postMessage({ type: 'took' });
                if (answer.includes(e.data.type)) {
                    p.onmessage = prev;
                    e.data.type === 'error' || e.data.type === 'rejected' ? reject(Error(e.data.message ?? e.data.error)) : resolve(e.data);
                }
            };
            p.postMessage(m);
        });
    }
    /** `p` within `ms`, else a refusal that says what did not answer. */
    function within(p, ms, what) {
        let timer;
        return Promise.race([p, new Promise((_, reject) => { timer = setTimeout(() => reject(Error(`${what} did not answer within ${Math.round(ms / 1000)} s`)), ms); })]).finally(() => clearTimeout(timer));
    }
    /**
     * Move the session's world to the other place, through a save and an exact restore: a server place is opened and
     * given the scene first, while the world goes on where it is; then the world is paused (the status says so), saved,
     * restored there and goes on as it was, its run, its epoch and its clock unchanged. False, and nothing moved, when
     * the place refuses it, does not answer in time (`openMs`, `moveMs`), or the world was replaced meanwhile: the world
     * then goes on where it was.
     */
    function relocate(to, why) {
        if (S.moving || S.closed || (to === 'away' ? S.place !== 'here' : S.place === 'here'))
            return Promise.resolve(false);
        S.moving = true;
        onPlace({ place: S.place, moving: to === 'away' ? away.kind : 'page', why });
        const from = S.port, epoch = S.epoch;
        let target = S.here;
        const refused = e => {
            if (to === 'away')
                target?.terminate?.();
            // Not asked again soon: a place that refused once is not tried at every frame.
            S.refusedAt = Date.now();
            onPlace({ place: S.place, refused: e.message });
            return false;
        };
        // A server place is opened and given the scene off the session's chain: its commands and records go on meanwhile.
        // Until the world is there, a failure of the place refuses the move; the world here is untouched.
        const opened = to !== 'away' ? Promise.resolve() : within((async () => {
            target = await away.port();
            const broke = new Promise((_, reject) => { target.onerror = e => reject(Error(e.message || 'the simulation place failed')); });
            target.postMessage({ type: 'open', rapierUrl, moduleUrl, rest, layout: layoutVerbs });
            target.postMessage({ type: 'speed', x: S.speed });
            await Promise.race([broke, ask(target, { type: 'load', epoch: S.epoch, settle: false, values: S.overrides, devices: S.defs, files: S.files ?? {}, compiled: unpackCompiled(S.compiled ?? { scene: S.scene }) }, ['loaded', 'error'])]);
        })(), openMs, `the ${away?.kind} place`);
        // Then, in its turn on the session's chain: paused, saved, restored there, and on.
        const swap = () => S.chain.then(async () => {
            if (epoch !== S.epoch || S.port !== from || S.closed)
                return refused(Error('the world was replaced while the place opened'));
            const wasRunning = S.running, recording = !!S.rec?.run.recorded;
            from.postMessage({ type: 'pause' });
            if (recording)
                from.postMessage({ type: 'record', on: false });
            try {
                const state = (await within(request({ type: 'save' }), moveMs, 'the save')).state;
                const done = await within(ask(target, { type: 'restore', id: 'move', state }, ['restored', 'rejected', 'error']), moveMs, 'the restore');
                if (!done.ok)
                    throw Error(done.reason ?? 'the place did not reach the saved state');
            }
            catch (e) {
                if (recording)
                    from.postMessage({ type: 'record', on: true, first: false });
                if (wasRunning)
                    from.postMessage({ type: 'run' });
                return refused(e);
            }
            target.onmessage = e => receive(e, target);
            if (to === 'away') {
                target.onerror = e => failed(Error(e.message || 'the simulation place failed'), true);
                S.here = from;
                from.onmessage = e => receive(e, from);
                S.place = away.kind;
                S.backTimer = setInterval(() => void checkBack(), backEveryMs);
            }
            else {
                clearInterval(S.backTimer);
                S.backTimer = null;
                from.terminate();
                S.here = null;
                S.place = 'here';
            }
            S.port = target;
            if (recording)
                post({ type: 'record', on: true, first: false });
            if (wasRunning)
                post({ type: 'run' });
            onPlace({ place: S.place, why });
            return true;
        });
        return opened.then(() => {
            const step = swap();
            S.chain = step.catch(() => false);
            return step;
        }, refused).finally(() => { S.moving = false; });
    }
    /** Away, the page's own host is asked for a second of the scene now and then: done fast enough, the session comes back. */
    async function checkBack() {
        if (S.moving || !S.here || !S.running || !S.hz)
            return;
        const steps = Math.max(1, Math.round(S.hz * S.speed)), b = await ask(S.here, { type: 'bench', steps }, ['benched', 'error']).catch(() => null);
        if (b && b.ms < BACK_SHARE * 1000)
            void relocate('here', `this page now steps a second of the scene in ${Math.round(b.ms)} ms`);
    }
    const api = {
        get layout() { return S.layout; }, get hz() { return S.hz; }, get sps() { return S.sps; }, get tactile() { return S.tactile; }, get values() { return S.values; },
        get run() { return S.rec; }, get latest() { return S.latest; }, get running() { return S.running; },
        /** Where the world runs now: `here` (the page's or the caller's own host), or the server place it moved to. */
        get place() { return S.place; },
        /** Move it now (`away` or `here`), as a page that falls behind does: → true when it moved. */
        move: (to, why = 'asked') => relocate(to, why),
        /** What a force drag holds now (its id for display): the drag handler sets it. */
        get grabbed() { return S.grabbed; }, set grabbed(id) { S.grabbed = id; },
        command, commands, load, say,
        /** The conversation of the run (or of a session with no run), oldest first: { t, from, text }. */
        conversation: () => (S.rec ? S.rec.run.streams.get('chat')?.records ?? [] : S.chat).filter(r => r.kind === 'note' && typeof r.text === 'string').map(r => ({ t: r.t, from: r.from, text: r.text, ...(r.to ? { to: r.to } : {}) })),
        /** Hear each line of the conversation; returns the function that stops it. */
        subscribeSay(fn) { sayListeners.add(fn); return () => sayListeners.delete(fn); },
        /** The scene the world runs now (as the host compiled it, for a world loaded from its source). */
        get scene() { return S.scene; },
        /** Give the host definitions a robot that joins will name (`add_robot` after it). Not recorded: the run names the device by its ref. */
        provide(defs) { S.defs = { ...S.defs, ...defs }; post({ type: 'devices', devices: defs }); },
        /** A question to the engine that changes nothing (`ops_state`, `ops_events`): its answer, not recorded. Refused for a verb that acts. */
        inspect(verb, body = {}) { return request({ type: 'inspect', epoch: S.epoch, cmd: { verb, ...body } }); },
        /** Hear each frame; returns the function that stops it. */
        subscribe(fn) { frameListeners.add(fn); return () => frameListeners.delete(fn); },
        /** What this session can do now: { verbs, rest, save, compile, record }; null before a world is loaded. */
        capabilities: () => S.caps && { ...S.caps, record: !!runOf },
        /** Starts the engine (again: from step 0, closing the run so far). The session, or null when it did not start. */
        async start({ run = false, reason } = {}) {
            S.epoch++;
            closeRun(reason);
            dropPort();
            S.latest = null;
            S.grabbed = null;
            S.layout = null;
            try {
                const defs = await devices(), fls = await files();
                if (S.closed)
                    return null;
                if (!await load({ compiled: { scene }, devices: defs, files: fls }))
                    return null;
            }
            catch (e) {
                onFail(e);
                return null;
            }
            if (run || S.running)
                api.play();
            return api;
        },
        /** Let the world go (`forget`: and what the next one would carry on from). */
        unload({ forget = false } = {}) { S.epoch++; S.latest = null; S.layout = S.caps = null; S.loading?.resolve(null); S.loading = null; if (S.port)
            post({ type: 'unload', forget }); },
        play() { S.running = true; void ensureRun().then(() => post({ type: 'run' })).catch(e => onError(e)); },
        pause() { S.running = false; if (S.port)
            post({ type: 'pause' }); },
        step(n = 1) { S.running = false; void ensureRun().then(() => post({ type: 'step', n })).catch(e => onError(e)); },
        speed(x) { S.speed = x; if (S.port)
            post({ type: 'speed', x }); },
        reset() { endRun('reset'); post({ type: 'reset' }); },
        /**
         * End the run so far and open the next where the world is now (`run.sink()` says where it goes: a walk records the
         * run it walks in, docs/fpv-walker.md § what is built). The world goes on; its steps from here are the new run's.
         */
        renew(reason) { endRun(reason); if (S.port)
            post({ type: 'record', on: false }); if (S.running)
            void ensureRun().catch(e => onError(e)); },
        /** Steps as fast as the host can (no drawing, no pacing): { steps, ms }. */
        bench(steps) { return new Promise((resolve, reject) => { S.pending.set('bench', { resolve, reject }); post({ type: 'bench', steps }); }); },
        /** The whole state of the simulation now (sim-save.js): never refused. */
        save: () => request({ type: 'save' }).then(m => m.state),
        /** Back to a `save()` of this scene: true, or false when it does not fit (nothing changed). Refused while recording. */
        restore: state => request({ type: 'restore', state }).then(m => m.ok),
        /** The commands of a session with no run: { verb, …body, by, step | error }, oldest first. */
        commandLog: () => [...S.log],
        /** Closes the run now, without waiting (the page is unloading). */
        closeNow(reason) { const r = S.rec?.run; if (r && !r.closed)
            r.closeNow?.({ reason }); },
        /** Stops the engine and closes the run. Resolves when what was recorded is written. */
        close(reason) { S.closed = true; S.epoch++; finishLoad(null); dropPort(); closeRun(reason); return S.chain; }
    };
    return api;
}
/**
 * A plant's forecast (`forecastOps`, sim-forecast.js) in a host of its own, so neither the page nor the running
 * simulation waits on it. `signal` stops it: the worker is ended and the promise rejects. → its result.
 */
export function forecastSim({ workerUrl, ask, signal, WorkerClass = globalThis.Worker }) {
    return hostOnce({ workerUrl, signal, WorkerClass, type: 'forecast', answer: 'forecasted', ask });
}
/**
 * An op's cell measured (`measureCell`, sim-cell.js) in a host of its own, a level below the plant's session.
 * `ask`: { scene, cell, of, rapierUrl?, devices?, overrides?, record? } → its measured values; with `record`,
 * { measured, frames }: every recorded frame of that stepping, one Float64Array, for the cell's own run.
 */
export function measureCellSim({ workerUrl, ask, signal, WorkerClass = globalThis.Worker }) {
    return hostOnce({ workerUrl, signal, WorkerClass, type: 'cell', answer: 'measured', ask });
}
/** One question to a host started for it, ended when it answers or `signal` stops it. */
function hostOnce({ workerUrl, signal, WorkerClass, type, answer, ask }) {
    return new Promise((resolve, reject) => {
        const worker = new WorkerClass(workerUrl, { type: 'module' }), end = () => { worker.terminate(); signal?.removeEventListener('abort', stop); };
        const stop = () => { end(); reject(Object.assign(Error(`${type} stopped`), { name: 'AbortError' })); };
        if (signal?.aborted)
            return stop();
        signal?.addEventListener('abort', stop);
        worker.onmessage = ({ data: m }) => { if (m.type === answer) {
            end();
            resolve(m.result);
        }
        else if (m.type === 'rejected' || m.type === 'error') {
            end();
            reject(Error(m.error ?? m.message));
        } };
        worker.onerror = e => { end(); reject(Error(e.message || `the ${type} worker failed`)); };
        worker.postMessage({ type, id: 1, ask });
    });
}
