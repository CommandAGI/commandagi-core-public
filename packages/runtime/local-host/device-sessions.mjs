/**
 * The host's device sessions and their connections (docs/devices.md § device, session, connection). Every channel this
 * host opens is a session here, of the kind its channel's format says (../../domain/world/device-sessions.js): a
 * terminal, a desktop, a browser, a kernel or a machine's channel. Whoever opens one is connected to it, and so is
 * everyone who opens it after: a session is never opened twice. A session outlives the page, the pane and the agent
 * that opened it; detaching ends no session that keeps running.
 *
 *   open(who, at)           → the session (no connection). A kind of which a channel holds many (a terminal) opens a
 *                             new one; any other kind answers the session already open on that channel, if there is one
 *   use(who, at, { via })   → open, then attach: the session with `connection`          (control.open is this)
 *   attach(who, { session }, { via, deliver }) → the session, the connection, what it said so far (`output`, `recent`)
 *   detach(who, connection) only the connection's own principal lets it go; then the let-go rule
 *   leave(who, { session }) its opener's leave ends it; anyone else's lets go of their connections (control.close is this)
 *   end(who, { session })   the explicit end
 *   list(who)               the sessions `who` may read, each with its connections
 *
 * `at` is { world, unit, channel, reality = 'physical', config?, proposal? }. `deliver(event)` makes a connection live:
 * it hears the session's events as they come, then `null` when the session ended.
 *
 * A session's home records its stream. `host`: ./control.mjs holds the driver and records every action with its
 * principal before it is sent. `page`: a workbench page holds the port (a page driver, or a host driver the person
 * connected there) and records; this host reaches it through control's page handle, and only the page ends it.
 *
 * The let-go rule, when the last connection detaches (the kind's `letGo`):
 *   keep  the session runs on. A driver that declares `idleMinutes` (drivers.js: an ephemeral cloud computer) ends it
 *         when that many minutes pass with no connection.
 *   safe  a physical session ends: its channel's safing verb, recorded first (control.safe), then the driver closes. A
 *         simulated one runs on. A page's session is released here; the page that holds the port keeps its own rule.
 * An end of a machine's physical session sends the safing verb first too: `ending` is safing, then the driver closes.
 *
 * Each session's state changes only through `transition` (the one table); no flag stands for a state.
 *
 * The page's routes (its window token; the page's person is the caller):
 *   GET  /sessions                  → { sessions }                   the sessions open here
 *   GET  /sessions/places           → { places: [{ world, worldName, unit, name, channel }] }  where a terminal opens:
 *                                     the shell channels of the physical worlds along the request's folder
 *   POST /sessions                  { world, unit, channel, reality?, config? } → the session (a desktop, a browser or
 *                                   a kernel already open on the channel is answered, not opened again)
 *   GET  /sessions/<id>/connect     newline-delimited JSON: { type: 'attached', session, connection, output, recent }
 *                                   first, then the session's events ({ type: 'bytes' | 'record' | 'frame' | 'status' … }),
 *                                   then { type: 'session', state: 'ended' }. The response is the connection: closing it
 *                                   detaches, and the let-go rule applies
 *   POST /sessions/<id>/send        { record } → control's send (each recorded with its principal first)
 *   POST /sessions/<id>/stop        the safing action (a terminal's ctrl-c, a kernel's interrupt)
 *   POST /sessions/<id>/end         the explicit end
 */
import { randomBytes } from 'node:crypto';
import { DRIVERS } from '../../domain/world/drivers.js';
import { sessionKindOf, transition, takes } from '../../domain/world/device-sessions.js';
/** The end a session's state record says: a shell that exited. */
const exitedOf = event => event.type === 'record' && event.record?.kind === 'state' && event.record.status === 'exited';
const refuse = (message, status = 400) => Object.assign(Error(message), { status });
/** A caller as the doors pass it: a verified identity, or a principal's name (control's identify checks it). */
const identity = who => typeof who === 'string' ? { principal: who, account: null } : who ?? {};
/** How many records a new connection hears of what the session said before it attached. */
const RECENT = 200;
/** Default on-demand stream keep-warm TTL (3 min): releasing a viewer keeps a leased stream warm without holding actuator authority. */
export const DEFAULT_KEEP_WARM_MS = 180_000;
const resolveKeepWarmMs = (keepWarm, keepWarmMs, configVal, fallback) => {
    if (keepWarmMs !== undefined) {
        const n = Number(keepWarmMs);
        return Number.isFinite(n) && n > 0 ? Math.min(DEFAULT_KEEP_WARM_MS, n) : 0;
    }
    if (keepWarm === true)
        return DEFAULT_KEEP_WARM_MS;
    if (keepWarm === false)
        return 0;
    const raw = configVal ?? fallback;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? Math.min(DEFAULT_KEEP_WARM_MS, n) : 0;
};
export function createDeviceSessions({ control, catalog = DRIVERS, keepWarmMs: defaultKeepWarmMs = 0 }) {
    /** control's session id → { id, kind, home, state, opener, at, idleMinutes, keepWarmMs, warmUntil, keepWarmTimer, controller, fenced, connections: Map<id, { id, by, via, role, deliver }>, untap, idle } */
    const sessions = new Map();
    function held(id) {
        const s = sessions.get(id);
        if (!s)
            throw refuse(`no session ${id} on this host (it ended, or it was never opened here)`, 404);
        return s;
    }
    const shown = s => ({
        ...control.describeSession(s.id),
        kind: s.kind.id,
        home: s.home,
        state: s.state,
        ...(s.idleMinutes ? { idleMinutes: s.idleMinutes } : {}),
        ...(s.keepWarmMs ? { keepWarmMs: s.keepWarmMs } : {}),
        ...(s.warmUntil ? { warmUntil: s.warmUntil } : {}),
        ...(s.controller ? { controller: s.controller } : {}),
        ...(s.fenced ? { fenced: s.fenced } : {}),
        connections: [...s.connections.values()].map(c => ({ connection: c.id, by: c.by, via: c.via, ...(c.role ? { role: c.role } : {}) }))
    });
    function tell(c, event) {
        try {
            c.deliver?.(event);
        }
        catch { /* a connection's own failure: its door detaches it */ }
    }
    function clearWarm(s) {
        clearTimeout(s.keepWarmTimer);
        s.keepWarmTimer = null;
        s.warmUntil = null;
    }
    /** Revoke active actuator authority (safing a physical machine session) without ending the session. */
    async function fenceActuator(s, who, why, connectionId = null) {
        const safed = s.kind.letGo === 'safe' && s.at.reality === 'physical' && s.home === 'host'
            ? await control.safe(who, { session: s.id }, why).catch(e => ({ error: e.message }))
            : null;
        s.fenced = { at: Date.now(), by: who.principal, reason: why };
        const notice = { type: 'fenced', reason: why, by: who.principal, ...(connectionId ? { connection: connectionId } : {}), ...(safed ? { safed } : {}) };
        for (const c of s.connections.values())
            tell(c, notice);
        return { fenced: true, reason: why, ...(safed ? { safed } : {}) };
    }
    /** Tell every connection that the session ended, and forget it. */
    function ended(s, why) {
        s.untap?.();
        clearTimeout(s.idle);
        clearWarm(s);
        sessions.delete(s.id);
        for (const c of s.connections.values()) {
            tell(c, { type: 'session', state: 'ended', why });
            tell(c, null);
        }
        s.connections.clear();
    }
    // A session control ended on its own (a stop of the unit, a page that closed, the host's close) ends here too.
    control.onForget((id, why) => {
        const s = sessions.get(id);
        if (!s || s.state !== 'open')
            return;
        s.state = transition(s.state, 'exited');
        ended(s, why);
    });
    /** The session's end: the safing verb where its kind says (a machine's physical session), then the driver closes. */
    async function finish(s, who, why) {
        s.state = transition(s.state, 'end');
        const safed = s.kind.letGo === 'safe' && s.at.reality === 'physical' && s.home === 'host' ? await control.safe(who, { session: s.id }, why).catch(e => ({ error: e.message })) : null;
        const closed = await control.closeDriver(who, { session: s.id }, { why }).catch(e => ({ closed: false, error: e.message }));
        s.state = transition(s.state, 'closed');
        ended(s, why);
        return { ...closed, ...(safed ? { safed } : {}) };
    }
    /** The last connection let go: the kind's rule (above), or on-demand keep-warm with immediate disconnect fencing. */
    async function letGo(s, who, { alreadyFenced = false } = {}) {
        if (s.home === 'page') {
            s.state = transition(s.state, 'end');
            const released = await control.closeDriver(who, { session: s.id }, { why: 'its last connection on this host let go' }).catch(e => ({ released: false, error: e.message }));
            s.state = transition(s.state, 'closed');
            ended(s, 'released: the page holds it');
            return released;
        }
        if (s.keepWarmMs > 0) {
            const fenceOut = alreadyFenced || s.kind.letGo !== 'safe' || s.at.reality !== 'physical'
                ? {}
                : await fenceActuator(s, who, 'last connection detached; actuator fenced while stream stays warm');
            clearWarm(s);
            s.warmUntil = Date.now() + s.keepWarmMs;
            s.keepWarmTimer = setTimeout(() => {
                if (sessions.get(s.id) === s && !s.connections.size && takes(s.state, 'end'))
                    void finish(s, s.opener, `stream keep-warm expired after ${s.keepWarmMs} ms with no viewer`);
            }, s.keepWarmMs);
            s.keepWarmTimer.unref?.();
            return { ...fenceOut, keepWarm: true, keepWarmMs: s.keepWarmMs, warmUntil: s.warmUntil };
        }
        if (s.kind.letGo === 'safe' && s.at.reality === 'physical')
            return finish(s, who, 'its last connection let go; nothing watches the device now');
        if (s.idleMinutes)
            s.idle = setTimeout(() => {
                if (sessions.get(s.id) === s && !s.connections.size && takes(s.state, 'end'))
                    void finish(s, s.opener, `no connection for ${s.idleMinutes} min`);
            }, s.idleMinutes * 60_000);
        return {};
    }
    /** The session open on a channel, of one reality, here. */
    const openOn = (at, address) => [...sessions.values()].find(s => s.state === 'open' && s.at.world === address && s.at.unit === at.unit && s.at.channel === at.channel && s.at.reality === at.reality);
    const api = {
        async open(who, { world, unit, channel, reality: asked, config = {}, proposal, keepWarm, keepWarmMs }) {
            who = identity(who);
            const kind = sessionKindOf(await control.declaredChannelOf({ world, unit, channel }));
            const at = { world, unit, channel, reality: await control.realityAt(world, asked) };
            if (!kind.many) {
                const there = openOn(at, control.addressOf(world));
                if (there && proposal !== undefined && control.describeSession(there.id).proposal !== control.addressOf(proposal))
                    throw refuse(`${unit}.${channel} is open in session ${there.id}, which acts under no such proposal: its opener ends it first`, 409);
                if (there)
                    return shown(there);
            }
            const warmMs = resolveKeepWarmMs(keepWarm, keepWarmMs, config.keepWarmMs, defaultKeepWarmMs);
            const s = { id: null, kind, home: 'host', state: 'opening', opener: who, at, idleMinutes: 0, keepWarmMs: warmMs, warmUntil: null, keepWarmTimer: null, controller: null, fenced: null, connections: new Map(), untap: null, idle: null };
            let opened;
            try {
                opened = await control.openDriver(who, { world, unit, channel, config, reality: at.reality, fresh: kind.many, ...(proposal !== undefined ? { proposal } : {}) });
            }
            catch (e) {
                s.state = transition(s.state, 'failed');
                throw e;
            }
            s.id = opened.session;
            s.home = opened.runs === 'page' ? 'page' : 'host';
            s.at = { ...at, world: opened.world, reality: opened.reality };
            const declared = catalog.find(d => d.id === opened.driver)?.config?.find(f => f.key === 'idleMinutes');
            s.idleMinutes = declared ? Number(config.idleMinutes ?? declared.default) || 0 : 0;
            s.state = transition(s.state, 'opened');
            sessions.set(s.id, s);
            // Every connection hears the session's events. A shell that exits ends its session.
            s.untap = control.tap(s.id, event => {
                for (const c of s.connections.values())
                    tell(c, event);
                if (exitedOf(event) && takes(s.state, 'exited')) {
                    s.state = transition(s.state, 'exited');
                    if (s.state === 'ended') {
                        ended(s, 'the shell exited');
                        void control.closeDriver(s.opener, { session: s.id }, { why: 'the shell exited' }).catch(() => { });
                    }
                }
            });
            return shown(s);
        },
        /** Connect to a session `who` may read (control's read checks it); the answer holds what it said so far. */
        async attach(who, { session: id }, { via = 'agent', deliver = null, role = null } = {}) {
            who = identity(who);
            const s = held(id);
            if (role === 'control' && s.controller && s.connections.has(s.controller))
                throw refuse(`session ${id} already has controlling connection ${s.controller}`, 409);
            // A page's session is read in its page: a connection here hears nothing live, and reads it when it asks.
            const { output, records } = s.home === 'page' ? await control.mayRead(who, { session: id }).then(() => ({})) : await control.read(who, { session: id, limit: RECENT, from: 0 });
            const c = { id: `k-${randomBytes(9).toString('hex')}`, by: who.principal, via, role, deliver };
            s.connections.set(c.id, c);
            if (role === 'control') {
                s.controller = c.id;
                s.fenced = null;
            }
            clearTimeout(s.idle);
            s.idle = null;
            clearWarm(s);
            return { ...shown(s), connection: c.id, ...(output ? { output } : {}), recent: records ?? [] };
        },
        async use(who, at, { via = 'agent', role = null } = {}) {
            return api.attach(who, { session: (await api.open(who, at)).session }, { via, role });
        },
        /** Let go of one connection; dropping the controlling client fences actuator authority; the last one's let-go follows the kind's rule or keep-warm TTL. */
        async detach(who, connection) {
            who = identity(who);
            for (const s of sessions.values()) {
                const c = s.connections.get(connection);
                if (!c)
                    continue;
                if (c.by !== who.principal)
                    throw refuse(`connection ${connection} is ${c.by}'s: only its own principal lets it go`, 403);
                s.connections.delete(connection);
                const wasController = s.controller === connection;
                let fencedOut = {};
                if (wasController) {
                    s.controller = null;
                    if (s.state === 'open')
                        fencedOut = await fenceActuator(s, who, 'controlling client disconnected', connection);
                }
                const after = !s.connections.size && s.state === 'open' ? await letGo(s, who, { alreadyFenced: wasController }) : {};
                return { ...fencedOut, ...after, detached: true, session: s.id, state: s.state, letGo: s.kind.letGo };
            }
            return { detached: false };
        },
        /**
         * A connected principal's leave lets go of its connections; its opener's leave, and the close of a principal that
         * is not connected (under control's own check: the opener, or any grant on the unit), end the session.
         */
        async leave(who, { session: id }) {
            who = identity(who);
            const s = held(id);
            const mine = [...s.connections.values()].filter(c => c.by === who.principal);
            if (s.home === 'host' && (s.opener.principal === who.principal || !mine.length))
                return api.end(who, { session: id });
            if (!mine.length)
                throw refuse(`session ${id} is the page's, and ${who.principal} holds no connection to it: it ends in its page`, 409);
            let out = null;
            for (const c of mine)
                out = await api.detach(who, c.id);
            return { closed: s.state === 'ended', ...out, note: s.home === 'page' ? 'you let go; the page that holds it keeps it open' : s.state === 'ended' ? 'the session ended: its last connection let go' : 'you let go; the session stays open for its other connections' };
        },
        /** End a session: with its own exit, the only way one ends. A page's session ends in its page. */
        async end(who, { session: id }) {
            who = identity(who);
            const s = held(id);
            if (s.home === 'page')
                throw refuse(`session ${id} is the page's: it ends where the person connected it; detach_session lets go`, 409);
            return { ...await finish(s, who, `ended by ${who.principal}`), ended: true, session: id, state: s.state };
        },
        async list(who) {
            for (const s of [...sessions.values()])
                if (!control.holds(s.id) && s.state === 'open') {
                    s.state = transition(s.state, 'exited');
                    ended(s, 'it closed');
                }
            const readable = new Set((await control.readable(who)).map(d => d.session));
            return [...sessions.values()].filter(s => readable.has(s.id)).map(shown);
        },
        /** Whether session `id` is one of these. */
        holds: id => sessions.has(id),
        /** Where a terminal opens: the shell channels of the physical worlds along the call's folder. */
        async places() {
            const out = [];
            for (const u of await control.units())
                for (const ch of u.reality === 'physical' ? u.channels ?? [] : [])
                    if (sessionKindOf(ch).id === 'terminal' && ch.driver)
                        out.push({ world: u.world, unit: u.unit, name: u.name ?? u.unit, channel: ch.id, driver: ch.driver });
            return out;
        },
        async closeAll() {
            for (const s of [...sessions.values()])
                if (s.home === 'host' && takes(s.state, 'end'))
                    await finish(s, s.opener, 'the host stopped');
        },
        /** The page's routes (above). `who` is the page's person; `send(status, body, type)` answers; true when handled. */
        async handle(req, res, pathname, { who, send, body }) {
            const m = /^\/sessions(?:\/([^/]+)\/(connect|send|stop|end))?$/.exec(pathname);
            if (!m)
                return false;
            const [, id, op] = m;
            try {
                if (!id && req.method === 'GET')
                    return send(200, { sessions: await api.list(who) }, 'application/json'), true;
                if (!id && req.method === 'POST') {
                    const b = await body();
                    return send(200, await api.open(who, {
                        world: b.world,
                        unit: b.unit,
                        channel: b.channel,
                        reality: b.reality ?? 'physical',
                        ...(b.config && typeof b.config === 'object' ? { config: b.config } : {}),
                        ...(b.keepWarm !== undefined ? { keepWarm: b.keepWarm } : {}),
                        ...(b.keepWarmMs !== undefined ? { keepWarmMs: b.keepWarmMs } : {})
                    }), 'application/json'), true;
                }
                if (op === 'connect' && req.method === 'GET') {
                    const q = req.url?.includes('?') ? new URLSearchParams(req.url.slice(req.url.indexOf('?') + 1)) : null;
                    const role = q?.get('role') || null;
                    const write = event => event === null ? res.end() : res.write(JSON.stringify(event) + '\n');
                    const attached = await api.attach(who, { session: id }, { via: 'page', deliver: write, role });
                    res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
                    write({ type: 'attached', ...attached });
                    req.on('close', () => void api.detach(who, attached.connection).catch(() => { }));
                    return true;
                }
                if (req.method !== 'POST')
                    return send(405, 'POST only'), true;
                held(id);
                if (op === 'send')
                    return send(200, await control.send(who, { session: id, record: (await body()).record }), 'application/json'), true;
                if (op === 'stop')
                    return send(200, await control.stop(who, { session: id }), 'application/json'), true;
                return send(200, await api.end(who, { session: id }), 'application/json'), true;
            }
            catch (e) {
                return send(e.status ?? (e instanceof SyntaxError ? 400 : 500), { error: e.message }, 'application/json'), true;
            }
        }
    };
    return api;
}
