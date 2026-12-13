/**
 * A page's presence in the Matrix (docs/matrix/together.md): the sockets to the cells near its walker and to its shared
 * session, and what they say, held as one state a view reads. The page gives it frames; it gives the page the others.
 *
 *   const t = together({ url: room => `/platform/v1/together/${room}/live`, WebSocket });
 *   t.move(frame)                      where my walker is now (10 a second): opens and closes cells as it walks
 *   t.setVisible('everyone')           hidden | party | everyone
 *   t.say(text), t.emote('wave')       to everyone who may see me (in a session, to the session)
 *   t.join(code), t.leave()            a shared session; `invite()` makes one (`POST …/together/sessions`)
 *   t.block(handle), t.report(handle, reason, note), t.follow(handle)
 *   t.subscribe(fn)                    fn(state) on every change: { me, peers, lines, session, following, followers }
 *
 * A socket that drops opens again after a pause that grows to 10 s; nothing is retried that a person did not ask for.
 * Nothing is kept: the lines are this page's memory, the last 200.
 */
import { cellsOfInterest, cellOf, chatLine, emote as emoteOf, visibility as visibilityOf, walkerFrame } from '../../domain/world/together.js';

const LINES = 200, STALE_MS = 15000;

/**
 * `url(room)` → the socket's address for `places/<z/x/y>` or `sessions/<code>` (the page's door adds its credential);
 * `post(path, body)` → the answer's JSON for the doors (`sessions`, `…/block`, `…/report`); `WebSocket` the page's.
 */
export function together({ url, post, WebSocket: WS = globalThis.WebSocket, now = () => Date.now() }) {
    const cells = new Map(), listeners = new Set();
    const st = { me: null, visible: 'hidden', session: null, peers: new Map(), lines: [], following: null, followers: new Map(), blocked: new Set(), refused: null };
    let frame = null, sessionSock = null, closed = false;

    const emit = () => { for (const fn of listeners) fn(view()); };
    const view = () => ({
        me: st.me, visible: st.visible, session: st.session, following: st.following, refused: st.refused,
        peers: [...st.peers.values()].filter(p => now() - p.at < STALE_MS && !st.blocked.has(p.handle)),
        lines: st.lines.slice(), followers: [...st.followers.values()],
    });

    function heard(room, msg) {
        switch (msg.t) {
            case 'hello':
                if (room.cell === homeCell()) st.me = msg.handle;
                st.me ??= msg.handle;
                break;
            case 'frame': {
                if (msg.handle === st.me) return;
                const f = walkerFrame(msg.frame);
                if (f) st.peers.set(msg.handle, { handle: msg.handle, name: String(msg.name ?? ''), frame: f, at: now(), via: room.name });
                break;
            }
            case 'gone': {
                const p = st.peers.get(msg.handle);
                if (p && p.via === room.name) st.peers.delete(msg.handle);
                break;
            }
            case 'say':
            case 'emote':
                if (st.blocked.has(msg.handle)) return;
                st.lines = [...st.lines, { kind: msg.t, handle: msg.handle, name: String(msg.name ?? ''), text: msg.t === 'say' ? String(msg.text ?? '') : null, emote: msg.t === 'emote' ? msg.emote : null, at: msg.at ?? now(), where: room.session ? 'session' : 'place', mine: msg.handle === st.me }].slice(-LINES);
                break;
            case 'followed':
                st.followers.set(msg.by, { handle: msg.by, name: String(msg.name ?? '') });
                break;
            case 'refused':
                st.refused = { what: msg.what, why: msg.why, at: now() };
                break;
            default:
                return;
        }
        emit();
    }

    /** A socket that opens again when it drops, until it is closed on purpose. */
    function room(name, query) {
        const r = { name, cell: name.startsWith('places/') ? name.slice('places/'.length) : null, session: name.startsWith('sessions/'), ws: null, wait: 500, shut: false, timer: null };
        const open = () => {
            if (r.shut || closed) return;
            const ws = new WS(url(name, query()));
            r.ws = ws;
            ws.addEventListener('open', () => {
                r.wait = 500;
                if (frame && st.visible !== 'hidden' && (r.session || r.cell === homeCell())) ws.send(JSON.stringify({ t: 'frame', frame }));
            });
            ws.addEventListener('message', ev => { try { heard(r, JSON.parse(ev.data)); } catch { /* not a frame of ours */ } });
            ws.addEventListener('close', () => {
                for (const [h, p] of st.peers) if (p.via === name) st.peers.delete(h);
                emit();
                if (!r.shut && !closed) r.timer = setTimeout(open, r.wait = Math.min(10000, r.wait * 2));
            });
        };
        r.close = () => { r.shut = true; clearTimeout(r.timer); try { r.ws?.close(); } catch { /* closing */ } };
        r.send = msg => { if (r.ws?.readyState === 1) r.ws.send(JSON.stringify(msg)); };
        open();
        return r;
    }

    const cellQuery = () => `visible=${st.visible}${st.session ? `&party=${st.session}` : ''}`;
    const homeCell = () => (frame ? cellOf(frame.at[0], frame.at[1]).key : null);
    const sendAll = (msg, only) => { for (const r of [...cells.values(), ...(sessionSock ? [sessionSock] : [])]) if (!only || only(r)) r.send(msg); };

    /** The cells to listen to for this place: open what is new, close what is far. */
    function listen(lat, lon) {
        const want = new Set(cellsOfInterest(lat, lon).map(k => `places/${k}`));
        for (const [k, r] of cells) if (!want.has(k)) { r.close(); cells.delete(k); }
        for (const k of want) if (!cells.has(k)) cells.set(k, room(k, cellQuery));
    }

    function reopenCells() {
        for (const r of cells.values()) r.close();
        cells.clear();
        if (frame) listen(frame.at[0], frame.at[1]);
    }

    return {
        /** Where my walker is now. Speaks in my own cell (and my session) only, and only when I am not hidden. */
        move(raw) {
            const f = walkerFrame(raw);
            if (!f) return;
            const was = homeCell();
            frame = f;
            if (homeCell() !== was || !cells.size) listen(f.at[0], f.at[1]);
            if (st.visible === 'hidden') return;
            sendAll({ t: 'frame', frame: f }, r => r.session || r.cell === homeCell());
        },
        /** Listen at a place without a walker (a flyer, or before landing). */
        look(lat, lon) { if (!frame) listen(lat, lon); },
        setVisible(v) {
            st.visible = visibilityOf(v);
            sendAll({ t: 'visible', v: st.visible });
            if (frame && st.visible !== 'hidden') sendAll({ t: 'frame', frame }, r => r.session || r.cell === homeCell());
            emit();
        },
        say(text, where = st.session ? 'session' : 'place') {
            const line = chatLine(text);
            if (!line) return false;
            if (where === 'session' && sessionSock) sessionSock.send({ t: 'say', text: line });
            else if (frame) cells.get(`places/${homeCell()}`)?.send({ t: 'say', text: line });
            return true;
        },
        emote(name) {
            const e = emoteOf(name);
            if (e) sendAll({ t: 'emote', name: e }, r => r.session || r.cell === homeCell());
            return !!e;
        },
        /** Make a shared session and join it → its code. */
        async invite() {
            const { code } = await post('sessions', {});
            this.join(code);
            return code;
        },
        join(code) {
            if (!/^[A-Z2-9]{8}$/.test(String(code ?? ''))) return false;
            sessionSock?.close();
            st.session = code;
            sessionSock = room(`sessions/${code}`, () => `visible=${st.visible}`);
            reopenCells();
            emit();
            return true;
        },
        leave() {
            sessionSock?.close();
            sessionSock = null;
            st.session = null;
            st.following = null;
            reopenCells();
            emit();
        },
        follow(handle) {
            st.following = handle ?? null;
            if (handle) sendAll({ t: 'follow', handle });
            emit();
        },
        /** Hide both ways at once, here and in every room; the door keeps a person's block. */
        async block(handle) {
            const where = st.peers.get(handle)?.via ?? (frame ? `places/${homeCell()}` : st.session ? `sessions/${st.session}` : null);
            st.blocked.add(handle);
            st.peers.delete(handle);
            if (st.following === handle) st.following = null;
            sendAll({ t: 'block', handle });
            emit();
            return where ? post(`${where}/block`, { handle }).catch(e => ({ error: String(e?.message ?? e) })) : { blocked: true };
        },
        report(handle, reason, note = '') {
            const where = st.peers.get(handle)?.via ?? (st.session ? `sessions/${st.session}` : `places/${homeCell()}`);
            return post(`${where}/report`, { handle, reason, note });
        },
        /** Handles this page blocks (the brand keeps them for its member; a person's are kept by the door). */
        blocked: () => [...st.blocked],
        state: view,
        subscribe(fn) { listeners.add(fn); fn(view()); return () => listeners.delete(fn); },
        close() {
            closed = true;
            for (const r of cells.values()) r.close();
            cells.clear();
            sessionSock?.close();
        },
    };
}
