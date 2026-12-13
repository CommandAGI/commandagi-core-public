/**
 * A file's live session, from a page (docs/sync.md § multiplayer): the socket of the platform's room for one file
 * (`/platform/v1/accounts/<id>/live/<path>`). It says when any door wrote the file (`changed`), who else is in the file
 * and where (`peers`), and carries this page's presence (`send`). Presence is never written to a file.
 *
 *   openLive(url) → { on('changed' | 'peers' | 'open', fn) → off, send(state), peers(), me(), close() }
 *
 * One socket for each url in a page, shared by every consumer (an editor's watch and its pane's presence), and closed
 * with the last of them. A socket that drops opens again after a pause that doubles up to 30 s. A file that changed
 * while the socket was away is not known, so each reopening says `changed` once: the reader reads the file again and
 * finds nothing new, or the change it missed.
 */
const open = new Map();

/** The socket's address for a page path (`/platform/v1/…`) on this page's own origin. */
const socketUrl = (path, base = globalThis.location) => (/^wss?:/.test(path) ? path : `${base?.protocol === 'https:' ? 'wss:' : 'ws:'}//${base?.host}${path}`);

export function openLive(url, { WebSocketImpl = globalThis.WebSocket, base = globalThis.location, pauseMs = 1000, timers = globalThis } = {}) {
    let shared = open.get(url);
    if (!shared) {
        shared = connect(url, { WebSocketImpl, base, pauseMs, timers });
        open.set(url, shared);
    }
    shared.users++;
    let closed = false;
    const mine = new Set();
    return {
        on(type, fn) {
            const entry = { type, fn };
            shared.listeners.add(entry);
            mine.add(entry);
            return () => { shared.listeners.delete(entry); mine.delete(entry); };
        },
        send: state => shared.send(state),
        peers: () => [...shared.peers.values()],
        me: () => shared.me,
        close() {
            if (closed)
                return;
            closed = true;
            for (const e of mine)
                shared.listeners.delete(e);
            if (--shared.users === 0) {
                open.delete(url);
                shared.end();
            }
        },
    };
}

/**
 * This page wrote something other than what its editor holds (a merged save): tell the file's readers here to read it
 * again, as another person's write would, without waiting for the platform's word.
 */
export function changedHere(url) {
    const shared = open.get(url);
    if (shared)
        for (const e of [...shared.listeners])
            if (e.type === 'changed')
                e.fn({ version: null, by: null, here: true });
}

function connect(url, { WebSocketImpl, base, pauseMs, timers }) {
    const s = { users: 0, listeners: new Set(), peers: new Map(), me: null, send, end };
    let ws = null, ended = false, pause = pauseMs, timer = null, last = null, opened = 0;
    const emit = (type, value) => { for (const e of [...s.listeners]) if (e.type === type) try { e.fn(value); } catch (err) { console.error(err); } };
    function dial() {
        if (ended || typeof WebSocketImpl !== 'function')
            return;
        try {
            ws = new WebSocketImpl(socketUrl(url, base));
        }
        catch {
            return later();
        }
        ws.onopen = () => {
            pause = pauseMs;
            // A reopening may have missed a write.
            if (opened++)
                emit('changed', { version: null, by: null, missed: true });
            if (last)
                ws.send(JSON.stringify({ t: 'presence', state: last }));
            emit('open', true);
        };
        ws.onmessage = ev => {
            let f;
            try {
                f = JSON.parse(String(ev.data));
            }
            catch {
                return;
            }
            if (f.t === 'changed')
                emit('changed', { version: f.version ?? null, by: f.by ?? null });
            else if (f.t === 'hello') {
                s.me = { session: f.session, who: f.who };
                s.peers = new Map((f.peers ?? []).map(p => [p.session, p]));
                emit('peers', [...s.peers.values()]);
            }
            else if (f.t === 'presence') {
                s.peers.set(f.session, { session: f.session, who: f.who, state: f.state ?? null });
                emit('peers', [...s.peers.values()]);
            }
            else if (f.t === 'gone') {
                s.peers.delete(f.session);
                emit('peers', [...s.peers.values()]);
            }
        };
        ws.onclose = () => {
            ws = null;
            if (s.peers.size) {
                s.peers.clear();
                emit('peers', []);
            }
            later();
        };
        ws.onerror = () => { };
    }
    function later() {
        if (ended)
            return;
        timer = timers.setTimeout(dial, pause);
        pause = Math.min(pause * 2, 30000);
    }
    function send(state) {
        last = state;
        if (ws?.readyState === 1)
            ws.send(JSON.stringify({ t: 'presence', state }));
    }
    function end() {
        ended = true;
        if (timer)
            timers.clearTimeout(timer);
        try {
            ws?.close();
        }
        catch { }
    }
    dial();
    return s;
}
